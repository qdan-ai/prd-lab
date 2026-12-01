import type { CommitRecord, DescriptionItem, DiffEntry, IndexReport, TreeEntry } from "./gateway-contract";
import { MAX_NUMBER_LENGTH } from "./number";
import type { CollabVersionState } from "./state";

/**
 * 公开业务 API 契约 `/api/collab/v1`（设计 T5）。网页、CLI、MCP 共用；响应一律带 contractVersion。
 * 认证复用 getSession()（浏览器 Cookie 或 Bearer prd_）；功能开关关闭时整组 404。
 * 错误响应沿用主站 `{ error_code, message, details? }`。
 */

export const COLLAB_API_PREFIX = "/api/collab/v1";
export const COLLAB_CONTRACT_VERSION = 1;

export type CollabRole = "lead" | "admin" | "member";

export type CollabProject = {
  id: string;
  name: string;
  visibility: "private" | "team";
  ownerId: string;
  /** 当前用户在本项目的角色；非成员（team 可见）为 null */
  myRole: CollabRole | null;
  repoStatus: "initializing" | "ready" | "failed";
  /** 最近一次成功定稿（正式内容）；还没有定稿为 null */
  official: { versionId: string; number: string; name: string; finalizedAt: string; commitOid: string } | null;
  /** 仅成员可见：Git 远端地址 */
  gitUrl: string | null;
  /** 系统方案 ID（界面不显示）：项目级分享沿用 `/api/v1/versions/{systemVersionId}/shares` 与 `/api/v1/shares/{id}` */
  systemVersionId: string;
  createdAt: string;
};

export type CollabVersionCard = {
  id: string;
  /** 版本分支 `refs/heads/versions/<id>`：作者往这里推内容 */
  branch: string;
  projectId: string;
  seriesId: string;
  kind: "primary" | "revision";
  /** 修订的起点定稿版本 ID */
  sourceFinalId: string | null;
  number: string;
  name: string;
  goal: string | null;
  description: DescriptionItem[];
  state: CollabVersionState;
  author: { id: string; name: string };
  /** 草稿 = 分支当前提交；待审核 = 冻结提交；定稿 = 定稿提交；还没有上传过内容时等于起点 */
  headOid: string;
  hasContent: boolean;
  /** 相对目标线落后（需同步）；定稿/已放弃为 false */
  behindTarget: boolean;
  /** 修订是否走维护线（不随新版更新） */
  onMaintenance: boolean;
  commitCount: number;
  /** 最近一次退回或定稿失败原因（草稿时显示） */
  lastReason: string | null;
  finalizedAt: string | null;
  tagName: string | null;
  rev: number;
  updatedAt: string;
};

/** GET /projects/:pid/versions：主版本倒序，每个主版本后紧跟其修订（倒序）。 */
export type VersionListResponse = {
  contractVersion: number;
  versions: Array<CollabVersionCard & { revisions: CollabVersionCard[] }>;
  includeAbandoned: boolean;
};

export type FinalAttemptView = {
  attemptId: string;
  opId: string;
  state: "executing" | "done" | "failed";
  failReason: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export type VersionDetailResponse = {
  contractVersion: number;
  version: CollabVersionCard;
  targetRef: string;
  lastAttempt: FinalAttemptView | null;
  /** 待审核时附索引检查结果 */
  indexReport: IndexReport | null;
};

export type CreateProjectRequest = { name: string; visibility: "private" | "team"; requestId: string };
export type CreateVersionRequest = {
  name: string;
  number: string;
  goal?: string;
  description?: DescriptionItem[];
  /** 修订：起点定稿版本 ID（须为该系列当前定稿） */
  sourceFinalId?: string;
};
export type PatchVersionRequest = { name?: string; goal?: string; description?: DescriptionItem[]; expectedRev: number };
/** description 整体替换版本描述；不传则沿用当前描述。 */
export type SubmitVersionRequest = { description?: DescriptionItem[]; expectedRev: number; opId: string };
export type ApproveVersionRequest = { expectedRev: number; opId: string };
export type ReturnVersionRequest = { reason: string; expectedRev: number };

export type CommitsResponse = { contractVersion: number; commits: CommitRecord[]; truncated: boolean };
export type DiffApiResponse = { contractVersion: number; base: string; head: string; files: DiffEntry[] };
export type TreeApiResponse = { contractVersion: number; commitOid: string; path: string; entries: TreeEntry[] };

/** GET /versions/:vid/index-check：按该版本当前可见提交检查 AGENTS.md 项目索引（申请前预检）。 */
export type IndexCheckApiResponse = { contractVersion: number; commitOid: string; indexReport: IndexReport };

/** POST /versions/:vid/preview-link → 预览签名地址（设计 T7） */
export type PreviewLinkResponse = { url: string; expiresAt: string };

/** 字段长度上限：主站校验与能力接口共用。 */
export const COLLAB_FIELD_LIMITS = {
  projectName: 128,
  versionNumber: MAX_NUMBER_LENGTH,
  versionName: 255,
  goal: 5000,
  descriptionItems: 200,
  descriptionText: 2000,
  returnReason: 2000,
} as const;

/**
 * GET /api/collab/v1（不需登录）：能力探测。功能开关关闭时 404。
 * Git 地址 = `${gitUrlPrefix}/<项目ID>.git`；授权页 = authorizeUrl（参数见接入说明）。
 */
export type CollabMetaResponse = {
  contractVersion: number;
  apiPrefix: string;
  gitUrlPrefix: string;
  authorizeUrl: string;
  limits: typeof COLLAB_FIELD_LIMITS & { maxPushBytes: number; pushTimeoutSeconds: number };
};

/** 新增错误码（主站 errors.ts 需同名登记） */
export const COLLAB_API_ERRORS = [
  "version_not_draft",
  "version_pending",
  "version_finalizing",
  "behind_target",
  "maint_contaminated",
  "index_invalid",
  "number_conflict",
  "repo_busy",
  "idempotency_conflict",
  "state_changed",
  "repo_not_ready",
  "gateway_unavailable",
] as const;

/** GET /projects/:pid 与 POST /projects 的响应。 */
export type ProjectResponse = { contractVersion: number; project: CollabProject };
export type ProjectListResponse = { contractVersion: number; projects: CollabProject[] };

/**
 * POST /versions/:vid/submit 与 /approve 的响应：
 * - pending：已冻结进入待审核（作者非创建者申请）；
 * - final：已定稿（创建者通过，或创建者自己申请）；
 * - executing：定稿仍在处理中（含主站 RPC 超时），客户端再看版本详情。
 * 定稿失败（behind_target / maint_contaminated / index_invalid 等）走错误响应，details 带 attemptId，版本已回到草稿。
 */
export type ActionResponse = {
  contractVersion: number;
  result: "pending" | "final" | "executing" | "draft" | "abandoned";
  version: CollabVersionCard;
  indexReport?: IndexReport;
  attemptId?: string;
};

export type CollabMember = { userId: string; name: string; role: CollabRole; addedAt: string };
export type MembersResponse = { contractVersion: number; members: CollabMember[] };
/** GET /projects/:pid/member-candidates（仅创建者）：站内全部有效账号，供选人加成员。 */
export type MemberCandidatesResponse = { contractVersion: number; users: Array<{ id: string; name: string; isMember: boolean }> };

/** 项目级分享链接（一个项目最多一条有效）；url 为访客入口。 */
export type CollabShare = { shareId: string; url: string; createdAt: string; passwordVersion: number; hasPassword: boolean };
/** GET/POST/PATCH /projects/:pid/share 的响应；GET 没有有效链接时 share 为 null。DELETE 成功为 204。 */
export type ProjectShareResponse = { contractVersion: number; share: CollabShare | null };

/** GET /versions/:vid/agent-prompt：复制给 Agent 的上下文；非成员不含 Git 地址。 */
export type AgentPromptResponse = { contractVersion: number; prompt: string; gitUrl: string | null };

/**
 * 访客（分享链接）看到的版本卡（设计 P8）：不含作者、退回原因、提交数与落后标记。
 * 列表不含已放弃的版本。
 */
export type CollabVisitorVersionCard = Pick<
  CollabVersionCard,
  | "id"
  | "seriesId"
  | "kind"
  | "sourceFinalId"
  | "number"
  | "name"
  | "goal"
  | "description"
  | "state"
  | "headOid"
  | "hasContent"
  | "onMaintenance"
  | "finalizedAt"
  | "tagName"
  | "updatedAt"
>;
export type VisitorVersionListResponse = {
  contractVersion: number;
  project: { name: string };
  versions: Array<CollabVisitorVersionCard & { revisions: CollabVisitorVersionCard[] }>;
};

// ---------- 预览签名地址与续期（设计 T7） ----------

/** 预览站路由前缀：`/c/<签名>/<pid>/<oid>/<路径>` */
export const COLLAB_PREVIEW_PREFIX = "/c";

/**
 * 签名过期后的文档导航续期（预览站 302 到主站，origin 取自签名载荷）：
 * - 站内用户：`<origin>/api/collab/v1/preview-refresh?next=<过期地址的路径+查询>`
 * - 访客：`<origin>/share/<shareId>/preview-refresh?cpid=<pid>&next=<同上>`（分享会话 Cookie 的 Path 为 /share/<shareId>）
 * 主站复核主体权限与「提交仍可见」后签新签名，302 回 `<预览站>/c/<新签名>/<pid>/<oid>/<原路径与查询>`；
 * 失败时站内用户得到 404 页，访客回到 `/share/<shareId>`。
 */
export const COLLAB_PREVIEW_REFRESH_PATH = `${COLLAB_API_PREFIX}/preview-refresh`;

export function collabPreviewPath(sig: string, pid: string, oid: string, path = ""): string {
  const rel = path.replace(/^\/+/, "");
  // 入口不带结尾斜杠：Next 会把结尾 / 308 去掉，那一跳不带沙箱响应头；预览站对空路径自行返回外壳或 302 到 index.html
  return rel ? `${COLLAB_PREVIEW_PREFIX}/${sig}/${pid}/${oid}/${rel}` : `${COLLAB_PREVIEW_PREFIX}/${sig}/${pid}/${oid}`;
}

/** 解析预览地址的路径部分（可带查询串）；不合规返回 null。 */
export function parseCollabPreviewPath(
  pathWithQuery: string,
): { sig: string; pid: string; oid: string; rest: string } | null {
  const m = /^\/c\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{40})(\/[^?#]*)?(\?[^#]*)?$/.exec(
    pathWithQuery,
  );
  if (!m) return null;
  return { sig: m[1]!, pid: m[2]!, oid: m[3]!, rest: `${m[4] ?? "/"}${m[5] ?? ""}` };
}
