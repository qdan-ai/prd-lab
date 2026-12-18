import { randomUUID } from "node:crypto";
import type { ApiClient } from "./api-client";

/**
 * 协同项目业务 API `/api/collab/v1`（契约见 core `collab/api-contract.ts`，这里只抄 CLI 用到的形状）。
 * CLI 与 `prd mcp` 共用；业务规则全在服务端，CLI 不各自实现（设计 D10）。
 */

export const COLLAB_API = {
  capabilities: "/api/collab/v1",
  projects: "/api/collab/v1/projects",
  project: (pid: string) => `/api/collab/v1/projects/${pid}`,
  projectVersions: (pid: string) => `/api/collab/v1/projects/${pid}/versions`,
  projectMembers: (pid: string) => `/api/collab/v1/projects/${pid}/members`,
  projectMemberCandidates: (pid: string) => `/api/collab/v1/projects/${pid}/member-candidates`,
  projectMember: (pid: string, uid: string) => `/api/collab/v1/projects/${pid}/members/${uid}`,
  projectShare: (pid: string) => `/api/collab/v1/projects/${pid}/share`,
  version: (vid: string) => `/api/collab/v1/versions/${vid}`,
  versionIndexCheck: (vid: string) => `/api/collab/v1/versions/${vid}/index-check`,
  versionPreviewLink: (vid: string) => `/api/collab/v1/versions/${vid}/preview-link`,
  versionAction: (vid: string, action: "submit" | "withdraw" | "approve" | "return" | "abandon" | "resume") =>
    `/api/collab/v1/versions/${vid}/${action}`,
} as const;

export const MAIN_REF = "refs/heads/main";
export const versionBranchRef = (vid: string) => `refs/heads/versions/${vid}`;

export type CollabState = "draft" | "pending" | "finalizing" | "final" | "abandoned";
export const STATE_LABEL: Record<CollabState, string> = {
  draft: "草稿",
  pending: "待审核",
  finalizing: "定稿处理中",
  final: "定稿",
  abandoned: "已放弃",
};

export type DescriptionItem = { kind?: "新增" | "调整" | "修复"; text: string };

export interface CollabProject {
  id: string;
  name: string;
  visibility: "private" | "team";
  ownerId: string;
  myRole: "lead" | "admin" | "member" | null;
  repoStatus: "initializing" | "ready" | "failed";
  official: { versionId: string; number: string; name: string; finalizedAt: string; commitOid: string } | null;
  gitUrl: string | null;
  systemVersionId: string;
  createdAt: string;
}

export interface CollabVersionCard {
  id: string;
  projectId: string;
  seriesId: string;
  kind: "primary" | "revision";
  sourceFinalId: string | null;
  number: string;
  name: string;
  goal: string | null;
  description: DescriptionItem[];
  state: CollabState;
  author: { id: string; name: string };
  headOid: string;
  hasContent: boolean;
  behindTarget: boolean;
  onMaintenance: boolean;
  commitCount: number;
  lastReason: string | null;
  finalizedAt: string | null;
  tagName: string | null;
  rev: number;
  updatedAt: string;
}

export interface VersionListResponse {
  contractVersion: number;
  versions: Array<CollabVersionCard & { revisions: CollabVersionCard[] }>;
  includeAbandoned: boolean;
}

export interface VersionDetailResponse {
  contractVersion: number;
  version: CollabVersionCard;
  targetRef: string;
  lastAttempt: { attemptId: string; opId: string; state: string; failReason: string | null } | null;
  indexReport: { ok: boolean; problems: Array<{ code: string; message: string; path?: string }> } | null;
}

export interface ActionResponse {
  contractVersion: number;
  result: "pending" | "final" | "executing" | "draft" | "abandoned";
  version: CollabVersionCard;
  indexReport?: { ok: boolean; problems: Array<{ code: string; message: string; path?: string }> };
  attemptId?: string;
}

export interface IndexCheckResponse {
  contractVersion: number;
  commitOid: string;
  indexReport: { ok: boolean; problems: Array<{ code: string; message: string; path?: string }> };
}

export interface PreviewLinkResponse {
  contractVersion: number;
  url: string;
  expiresAt: string;
}

export interface CollabMember {
  userId: string;
  name: string;
  role: "lead" | "admin" | "member";
  addedAt: string;
}

export interface MemberCandidate {
  id: string;
  name: string;
  isMember: boolean;
}

export interface CollabCapabilities {
  contractVersion: number;
  apiPrefix: string;
  gitUrlPrefix: string;
  authorizeUrl: string;
  limits?: Record<string, number>;
}

/** 业务失败：与主站错误体同形，CLI 统一非零退出，MCP 转成 isError。 */
export class CollabOpError extends Error {
  constructor(
    readonly status: number,
    readonly error_code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CollabOpError";
  }
}

export function fail(res: { status: number; error?: { error_code?: string; message?: string; details?: Record<string, unknown> } }): never {
  throw new CollabOpError(res.status, res.error?.error_code ?? "unknown", res.error?.message ?? "", res.error?.details);
}

export function flatCards(list: VersionListResponse): CollabVersionCard[] {
  return list.versions.flatMap((v) => [v, ...v.revisions]);
}

export async function getCollabProject(client: ApiClient, pid: string): Promise<CollabProject | null> {
  const res = await client.get<{ project: CollabProject }>(COLLAB_API.project(pid));
  if (res.status === 404) return null;
  if (res.status !== 200 || !res.data) fail(res);
  return res.data.project;
}

export async function listCollabProjects(client: ApiClient): Promise<CollabProject[]> {
  const res = await client.get<{ projects: CollabProject[] }>(COLLAB_API.projects);
  if (res.status !== 200 || !res.data) fail(res);
  return res.data.projects;
}

export async function getCollabVersion(client: ApiClient, vid: string): Promise<VersionDetailResponse | null> {
  const res = await client.get<VersionDetailResponse>(COLLAB_API.version(vid));
  if (res.status === 404) return null;
  if (res.status !== 200 || !res.data) fail(res);
  return res.data;
}

export async function listCollabVersions(client: ApiClient, pid: string, includeAbandoned = false): Promise<VersionListResponse> {
  const res = await client.get<VersionListResponse>(
    `${COLLAB_API.projectVersions(pid)}${includeAbandoned ? "?includeAbandoned=1" : ""}`,
  );
  if (res.status !== 200 || !res.data) fail(res);
  return res.data;
}

export async function getMe(client: ApiClient): Promise<{ id: string; name: string }> {
  const res = await client.get<{ id: string; name: string }>("/api/v1/me");
  if (res.status !== 200 || !res.data) fail(res);
  return res.data;
}

export function newOpId(): string {
  return `cli-${randomUUID()}`;
}

/**
 * 版本描述参数：JSON 数组（`[{"kind":"新增","text":"…"}]`）或多行文本，每行一条，
 * 行首可带「新增:」「调整：」「【修复】」等标签与「- 」列表符号。
 */
export function parseDescriptionArg(raw: string | undefined): DescriptionItem[] | undefined {
  if (raw === undefined) return undefined;
  const s = String(raw).trim();
  if (s.startsWith("[")) {
    const parsed = JSON.parse(s) as unknown;
    if (!Array.isArray(parsed)) throw new CollabOpError(400, "validation_error", "--description 的 JSON 必须是数组");
    return parsed as DescriptionItem[];
  }
  const items: DescriptionItem[] = [];
  for (const line of s.split(/\r?\n|；/)) {
    let t = line.trim().replace(/^[-*•]\s*/, "");
    if (!t) continue;
    const m = /^(?:【(新增|调整|修复)】|(新增|调整|修复)\s*[:：])\s*(.*)$/.exec(t);
    if (m) {
      const kind = (m[1] ?? m[2]) as DescriptionItem["kind"];
      t = m[3]!.trim();
      if (t) items.push({ kind, text: t });
    } else {
      items.push({ text: t });
    }
  }
  return items;
}

export function describeItems(items: DescriptionItem[]): string {
  return items.map((d) => `- ${d.kind ? `【${d.kind}】` : ""}${d.text}`).join("\n");
}
