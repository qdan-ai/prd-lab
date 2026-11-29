import type { CommitRecord, DescriptionItem, DiffEntry, IndexReport, TreeEntry } from "./gateway-contract";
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
  createdAt: string;
};

export type CollabVersionCard = {
  id: string;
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
export type SubmitVersionRequest = { description: DescriptionItem[]; expectedRev: number; opId: string };
export type ApproveVersionRequest = { expectedRev: number; opId: string };
export type ReturnVersionRequest = { reason: string; expectedRev: number };

export type CommitsResponse = { contractVersion: number; commits: CommitRecord[]; truncated: boolean };
export type DiffApiResponse = { contractVersion: number; base: string; head: string; files: DiffEntry[] };
export type TreeApiResponse = { contractVersion: number; commitOid: string; path: string; entries: TreeEntry[] };

/** POST /versions/:vid/preview-link → 预览签名地址（设计 T7） */
export type PreviewLinkResponse = { url: string; expiresAt: string };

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
] as const;
