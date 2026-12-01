/**
 * git-gateway 内部 RPC 契约（设计 T1 / T6）。只在容器网络内使用，不经 nginx 对外。
 * 调用方：主站（业务 API）、预览站（读文件）。认证：请求头 `x-collab-internal-secret` = env COLLAB_INTERNAL_SECRET。
 * 所有涉及「Git 状态 + 版本状态」的写操作（建库、建版本分支、申请冻结、定稿、恢复）都在 gateway 的项目互斥锁内完成；
 * gateway 直接读写 MySQL 的 collab_* 表（用 @prd-lab/core 的 db），主站不并行写这些状态。
 *
 * 错误统一返回 `{ error_code, message, details? }`，HTTP 状态见 GATEWAY_ERROR_STATUS。
 */

export const GATEWAY_INTERNAL_PREFIX = "/internal/v1";
export const GATEWAY_SECRET_HEADER = "x-collab-internal-secret";

/** Git Smart HTTP 对外路径前缀：<主站 host>/git/<projectId>.git/... 由 nginx 转发到 gateway。 */
export const GIT_HTTP_PREFIX = "/git";

/** 推送上限默认值：gateway 读 COLLAB_GW_MAX_PUSH_BYTES / COLLAB_GW_REQUEST_TIMEOUT_MS 覆盖；主站能力接口按同名 env 报给客户端。 */
export const COLLAB_PUSH_LIMIT_DEFAULTS = { maxPushBytes: 100 * 1024 * 1024, requestTimeoutMs: 10 * 60_000 } as const;

export const GATEWAY_ERROR_STATUS = {
  unauthorized: 401,
  not_found: 404,
  validation_error: 400,
  repo_busy: 409, // 项目锁等待超时
  repo_not_ready: 409,
  version_not_draft: 409,
  version_pending: 409,
  version_finalizing: 409,
  state_changed: 409, // rev 或状态与预期不符（条件更新失败）
  behind_target: 409, // 版本内容未包含目标线当前内容
  maint_contaminated: 409, // 维护线订正里混入了其他系列的新定稿
  index_invalid: 422, // AGENTS.md 项目索引不合格
  idempotency_conflict: 409, // 同 opId 不同项目/版本/操作人
  forbidden_role: 403,
  internal_error: 500,
} as const;
export type GatewayErrorCode = keyof typeof GATEWAY_ERROR_STATUS;

export type GatewayError = { error_code: GatewayErrorCode; message: string; details?: Record<string, unknown> };

// ---------- 读 ----------

/** GET /repos/:pid/refs */
export type RefsResponse = {
  main: string;
  /** versionId → 版本分支当前提交 */
  versions: Record<string, string>;
  /** seriesId → 维护线当前提交 */
  maint: Record<string, string>;
  /** 标签名（release/<编号>）→ 附注标签对象与其指向的提交 */
  tags: Record<string, { tagOid: string; commitOid: string }>;
};

/** GET /repos/:pid/tree?oid=<commit>&path=<目录，可空> */
export type TreeEntry = { path: string; name: string; type: "blob" | "tree"; size: number | null; oid: string };
export type TreeResponse = { commitOid: string; path: string; entries: TreeEntry[] };

/** GET /repos/:pid/blob?oid=<commit>&path=<文件> → 原始字节；响应头 content-length、x-collab-blob-oid */

/** GET /repos/:pid/log?to=<commit>&exclude=<commit，可空>&limit=<默认 200> → to 可达、exclude 不可达的提交，新到旧 */
export type CommitRecord = {
  oid: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authoredAt: string; // ISO
  committedAt: string; // ISO
  subject: string;
  body: string;
};
export type LogResponse = { commits: CommitRecord[]; truncated: boolean };

/** GET /repos/:pid/diff?from=<commit>&to=<commit> → 文件级差异 */
export type DiffEntry = {
  status: "added" | "modified" | "deleted" | "renamed";
  path: string;
  oldPath?: string;
  additions: number | null; // 二进制为 null
  deletions: number | null;
};
export type DiffResponse = { from: string; to: string; files: DiffEntry[] };

/** GET /repos/:pid/is-ancestor?ancestor=<oid>&descendant=<oid> */
export type IsAncestorResponse = { ancestor: string; descendant: string; result: boolean };

/** POST /repos/:pid/index-check { oid } → AGENTS.md 项目索引检查报告（设计 P7） */
export type IndexReport = {
  ok: boolean;
  problems: Array<{ code: string; message: string; path?: string }>;
};

// ---------- 写（均在项目互斥锁内） ----------

/** POST /repos/:pid/init { requestId } → 建裸库、写配置、写空树初始提交到 main；幂等（设计 T6a） */
export type InitRepoRequest = { requestId: string };
export type InitRepoResponse = { mainOid: string; created: boolean };

/** POST /repos/:pid/versions/:vid/branch { baseOid } → 创建 refs/heads/versions/<vid> 指向 baseOid；已存在且同值即成功 */
export type CreateBranchRequest = { baseOid: string };
export type CreateBranchResponse = { ref: string; oid: string };

/**
 * POST /repos/:pid/versions/:vid/submit（设计 T6b，作者非创建者）
 * 锁内：读分支头 → 目标线祖先检查（否则 behind_target）→ 条件更新 state=pending, submitted_oid, description, rev+1
 */
export type SubmitRequest = {
  actorId: string;
  expectedRev: number;
  /** 申请时的最终描述（无序列表条目）；冻结进版本，通过时写入标签说明 */
  description: DescriptionItem[];
};
export type SubmitResponse = { versionId: string; state: "pending"; submittedOid: string; rev: number; indexReport: IndexReport };

/**
 * POST /repos/:pid/versions/:vid/finalize（设计 T6c；创建者通过，或创建者自己申请）
 * selfSubmit=true：创建者自己的草稿，锁内读分支头作为 new_oid，并以 description 作为最终描述。
 * 同 opId 重放：done → 原结果；executing → state=executing；opId 属于不同项目/版本/操作人 → idempotency_conflict。
 */
export type FinalizeRequest = {
  opId: string;
  actorId: string;
  expectedRev: number;
  selfSubmit: boolean;
  description?: DescriptionItem[];
};
export type FinalizeResponse =
  | { state: "done"; attemptId: string; versionId: string; newOid: string; targetRef: string; tagName: string; tagOid: string }
  | { state: "failed"; attemptId: string; versionId: string; failCode: GatewayErrorCode; failReason: string }
  | { state: "executing"; attemptId: string; versionId: string };

/** POST /repos/:pid/recover → 立即对该项目执行一次恢复流程（启动与定期也会执行） */
export type RecoverResponse = { checked: number; completed: number; failed: number; frozen: number };

/** POST /repos/:pid/gc → 持项目锁执行 git gc（设计 T9，低峰由运维或定时任务调用）。仓库自动 gc 已关闭。 */
export type GcResponse = { ok: true };

/**
 * 实现约定（git-gateway 阶段 2 补充）：
 * - finalize 的 done / failed / executing 三种结果都以 HTTP 200 返回；进入第 1 步之前的拒绝（state_changed、forbidden_role、
 *   version_finalizing、repo_busy 等）走错误响应。
 * - collab_final_attempts.fail_reason 存储格式为 `<GatewayErrorCode>: <说明>`；collab_versions.last_reason 只存说明。
 * - 恢复遇到无法自动判定的组合时把 collab_repos.status 置为 failed（停止写入、待人工处理）。
 */

// ---------- 共用 ----------

/** 版本描述条目（设计 P7）：kind 为可选标签。 */
export type DescriptionItem = { kind?: "新增" | "调整" | "修复"; text: string };
