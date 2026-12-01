import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  canReadCollabOnline,
  COLLAB_FIELD_LIMITS,
  collabFinalAttempts,
  collabVersions,
  compareVersionNumbers,
  computeTargetLine,
  db,
  getCollabMembership,
  getCollabProject,
  isUuid,
  MAIN_REF,
  users,
  versionBranchRef,
  versions,
  type CollabMembership,
  type CollabProjectRow,
  type CollabVersionCard,
  type CollabVersionState,
  type CollabVisitorVersionCard,
  type DescriptionItem,
  type RefsResponse,
  type TargetLine,
} from "@prd-lab/core";
import type { ErrorCode } from "@/lib/api/errors";
import { gateway } from "./gateway-client";

/**
 * 协同项目主站侧的读取与判定（设计 T5 / P2 / P6 / D7）。
 * Git 真相在 gateway：分支头、目标线当前值、祖先关系、提交记录都经 RPC 读取；
 * 数据库只有版本卡、冻结值与定稿尝试。
 */

export class CollabError extends Error {
  constructor(
    readonly code: ErrorCode,
    message?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
    this.name = "CollabError";
  }
}

export type ProjectAccess = {
  project: CollabProjectRow;
  membership: CollabMembership;
  systemVersionId: string;
};

/** 系统方案：协同项目唯一的 versions 行（界面不显示，供分享绑定）。 */
export async function systemVersionIdOf(projectId: string): Promise<string | null> {
  const rows = await db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.projectId, projectId), isNull(versions.archivedAt)))
    .orderBy(asc(versions.seqNo))
    .limit(1);
  return rows[0]?.id ?? null;
}

/** 站内可读者（team 可见或当前成员；站点管理员不例外）。不可读一律 not_found（防探测）。 */
export async function loadReadableProject(pid: string, userId: string): Promise<ProjectAccess> {
  if (!isUuid(pid)) throw new CollabError("not_found");
  const project = await getCollabProject(pid);
  if (!project) throw new CollabError("not_found");
  const membership = await getCollabMembership(pid, userId);
  if (!canReadCollabOnline(project, membership)) throw new CollabError("not_found");
  const systemVersionId = await systemVersionIdOf(pid);
  if (!systemVersionId) throw new CollabError("not_found");
  return { project, membership, systemVersionId };
}

/** 成员才能做的动作：已移除 → not_member；可读的非成员 → forbidden_role。 */
export function requireMember(access: ProjectAccess): void {
  if (access.membership.status === "member") return;
  if (access.membership.status === "removed") throw new CollabError("not_member", "你已不是该项目成员");
  throw new CollabError("forbidden_role", "只有项目成员可以执行此操作");
}

export function requireReady(access: ProjectAccess): void {
  if (access.project.repoStatus !== "ready") {
    throw new CollabError("repo_not_ready", "项目仓库还没有初始化完成", { repoStatus: access.project.repoStatus });
  }
}

export type VersionRow = typeof collabVersions.$inferSelect & { authorName: string };

export async function loadVersionRow(vid: string): Promise<VersionRow | null> {
  if (!isUuid(vid)) return null;
  const rows = await db
    .select({ v: collabVersions, authorName: users.name })
    .from(collabVersions)
    .innerJoin(users, eq(users.id, collabVersions.authorId))
    .where(eq(collabVersions.id, vid))
    .limit(1);
  const r = rows[0];
  return r ? { ...r.v, authorName: r.authorName } : null;
}

export async function listVersionRows(projectId: string): Promise<VersionRow[]> {
  const rows = await db
    .select({ v: collabVersions, authorName: users.name })
    .from(collabVersions)
    .innerJoin(users, eq(users.id, collabVersions.authorId))
    .where(eq(collabVersions.projectId, projectId));
  return rows.map((r) => ({ ...r.v, authorName: r.authorName }));
}

/** 版本 + 其项目的站内读取权限。 */
export async function loadReadableVersion(vid: string, userId: string): Promise<{ access: ProjectAccess; version: VersionRow }> {
  const version = await loadVersionRow(vid);
  if (!version) throw new CollabError("not_found");
  const access = await loadReadableProject(version.projectId, userId);
  return { access, version };
}

// ---------------------------------------------------------------------------------------------
// Git 上下文：引用现状 + 定稿尝试

export type AttemptRow = typeof collabFinalAttempts.$inferSelect;

export type GitContext = {
  refs: RefsResponse;
  /** 每个版本的成功定稿（至多一条） */
  doneByVersion: Map<string, AttemptRow>;
  /** 每个版本最近一条 executing 尝试 */
  executingByVersion: Map<string, AttemptRow>;
  /** 系列当前定稿：该系列最新一次成功定稿 */
  seriesFinal: Map<string, AttemptRow>;
};

export async function loadAttempts(projectId: string): Promise<Omit<GitContext, "refs">> {
  const rows = await db
    .select({ a: collabFinalAttempts, seriesId: collabVersions.seriesId })
    .from(collabFinalAttempts)
    .innerJoin(collabVersions, eq(collabVersions.id, collabFinalAttempts.versionId))
    .where(and(eq(collabFinalAttempts.projectId, projectId), inArray(collabFinalAttempts.state, ["done", "executing"])));
  const doneByVersion = new Map<string, AttemptRow>();
  const executingByVersion = new Map<string, AttemptRow>();
  const seriesFinal = new Map<string, AttemptRow>();
  const t = (a: AttemptRow) => new Date(a.finishedAt ?? a.createdAt).getTime();
  for (const { a, seriesId } of rows) {
    if (a.state === "done") {
      doneByVersion.set(a.versionId, a);
      const cur = seriesFinal.get(seriesId);
      if (!cur || t(a) > t(cur)) seriesFinal.set(seriesId, a);
    } else {
      const cur = executingByVersion.get(a.versionId);
      if (!cur || t(a) > t(cur)) executingByVersion.set(a.versionId, a);
    }
  }
  return { doneByVersion, executingByVersion, seriesFinal };
}

export async function loadGitContext(projectId: string): Promise<GitContext> {
  const [refs, attempts] = await Promise.all([gateway.refs(projectId), loadAttempts(projectId)]);
  return { refs, ...attempts };
}

/** 当前可见提交：草稿/已放弃 = 分支头；待审核 = 冻结提交；定稿中 = 本次尝试的提交；定稿 = 定稿提交。 */
export function visibleOid(v: VersionRow, ctx: GitContext): string {
  switch (v.state) {
    case "final":
      return ctx.doneByVersion.get(v.id)?.newOid ?? v.submittedOid ?? v.baseOid;
    case "finalizing":
      return ctx.executingByVersion.get(v.id)?.newOid ?? v.submittedOid ?? ctx.refs.versions[v.id] ?? v.baseOid;
    case "pending":
      return v.submittedOid ?? ctx.refs.versions[v.id] ?? v.baseOid;
    default:
      return ctx.refs.versions[v.id] ?? v.baseOid;
  }
}

/** 目标线（设计 D7）。定稿版本取定稿时的目标。 */
export function targetLineOf(v: VersionRow, ctx: GitContext): TargetLine {
  const done = ctx.doneByVersion.get(v.id);
  if (v.state === "final" && done) {
    const base = done.expectedOldOid ?? v.baseOid;
    return { ref: done.targetRef, currentOid: done.expectedOldOid, baseOid: base, createsMaint: done.targetCreated === 1 };
  }
  const seriesFinalOid = ctx.seriesFinal.get(v.seriesId)?.newOid ?? null;
  if (v.kind === "revision" && !seriesFinalOid) {
    return { ref: MAIN_REF, currentOid: ctx.refs.main, baseOid: ctx.refs.main, createsMaint: false };
  }
  return computeTargetLine({
    kind: v.kind,
    seriesId: v.seriesId,
    mainOid: ctx.refs.main,
    seriesFinalOid,
    maintOid: ctx.refs.maint[v.seriesId] ?? null,
  });
}

const ACTIVE_STATES: readonly CollabVersionState[] = ["draft", "pending", "finalizing"];

async function behindTarget(pid: string, v: VersionRow, head: string, target: TargetLine): Promise<boolean> {
  if (!ACTIVE_STATES.includes(v.state)) return false;
  if (head === target.baseOid) return false;
  const r = await gateway.isAncestor(pid, target.baseOid, head);
  return !r.result;
}

/** 提交记录范围：草稿/待审核 = 目标线..版本头；定稿 = expected_old_oid..new_oid（设计 T7）。 */
export function commitRange(v: VersionRow, ctx: GitContext): { to: string; exclude: string | null } {
  const head = visibleOid(v, ctx);
  if (v.state === "final") {
    const done = ctx.doneByVersion.get(v.id);
    return { to: head, exclude: done?.expectedOldOid ?? v.baseOid };
  }
  return { to: head, exclude: targetLineOf(v, ctx).baseOid };
}

function iso(d: Date | string | null | undefined): string | null {
  return d ? new Date(d).toISOString() : null;
}

export function descriptionOf(v: { description: unknown }): DescriptionItem[] {
  return Array.isArray(v.description) ? (v.description as DescriptionItem[]) : [];
}

export async function buildCard(pid: string, v: VersionRow, ctx: GitContext): Promise<CollabVersionCard> {
  const head = visibleOid(v, ctx);
  const target = targetLineOf(v, ctx);
  const done = ctx.doneByVersion.get(v.id);
  const range = commitRange(v, ctx);
  const [behind, commitCount] = await Promise.all([
    behindTarget(pid, v, head, target),
    range.exclude === range.to ? Promise.resolve(0) : gateway.log(pid, range.to, range.exclude).then((l) => l.commits.length),
  ]);
  return {
    id: v.id,
    branch: versionBranchRef(v.id),
    projectId: v.projectId,
    seriesId: v.seriesId,
    kind: v.kind,
    sourceFinalId: v.sourceFinalId,
    number: v.number,
    name: v.name,
    goal: v.goal,
    description: descriptionOf(v),
    state: v.state,
    author: { id: v.authorId, name: v.authorName },
    headOid: head,
    hasContent: head !== v.baseOid,
    behindTarget: behind,
    onMaintenance: v.kind === "revision" && target.ref !== MAIN_REF,
    commitCount,
    lastReason: v.state === "draft" ? v.lastReason : null,
    finalizedAt: iso(done?.finishedAt ?? null),
    tagName: done?.tagName ?? null,
    rev: v.rev,
    updatedAt: iso(v.updatedAt)!,
  };
}

/** 访客卡：不含作者、退回原因、提交数、落后标记（设计 P8），不调用提交记录相关 RPC。 */
export function buildVisitorCard(v: VersionRow, ctx: GitContext): CollabVisitorVersionCard {
  const head = visibleOid(v, ctx);
  const target = targetLineOf(v, ctx);
  const done = ctx.doneByVersion.get(v.id);
  return {
    id: v.id,
    seriesId: v.seriesId,
    kind: v.kind,
    sourceFinalId: v.sourceFinalId,
    number: v.number,
    name: v.name,
    goal: v.goal,
    description: descriptionOf(v),
    state: v.state,
    headOid: head,
    hasContent: head !== v.baseOid,
    onMaintenance: v.kind === "revision" && target.ref !== MAIN_REF,
    finalizedAt: iso(done?.finishedAt ?? null),
    tagName: done?.tagName ?? null,
    updatedAt: iso(v.updatedAt)!,
  };
}

/** 主版本倒序，修订挂在主版本下（倒序）。 */
export function groupCards<T extends { id: string; seriesId: string; kind: "primary" | "revision"; number: string }>(
  cards: T[],
): Array<T & { revisions: T[] }> {
  const desc = (a: T, b: T) => compareVersionNumbers(b.number, a.number, b.id, a.id);
  const revisions = new Map<string, T[]>();
  for (const c of cards) {
    if (c.kind !== "revision") continue;
    const list = revisions.get(c.seriesId) ?? [];
    list.push(c);
    revisions.set(c.seriesId, list);
  }
  return cards
    .filter((c) => c.kind === "primary")
    .sort(desc)
    .map((c) => ({ ...c, revisions: (revisions.get(c.id) ?? []).sort(desc) }));
}

/** 所有当前可见提交（预览签名与续期的放行范围，设计 T7「只为可见提交签发」）。 */
export function visibleOids(rows: VersionRow[], ctx: GitContext, opts: { includeAbandoned: boolean }): Set<string> {
  const out = new Set<string>();
  for (const v of rows) {
    if (v.state === "abandoned" && !opts.includeAbandoned) continue;
    out.add(visibleOid(v, ctx));
  }
  return out;
}

/** 正式内容：最近一次目标为 main 的成功定稿。 */
export async function officialOf(projectIds: string[]) {
  if (projectIds.length === 0) return new Map<string, { versionId: string; number: string; name: string; finalizedAt: string; commitOid: string }>();
  const rows = await db
    .select({
      projectId: collabFinalAttempts.projectId,
      versionId: collabFinalAttempts.versionId,
      newOid: collabFinalAttempts.newOid,
      finishedAt: collabFinalAttempts.finishedAt,
      createdAt: collabFinalAttempts.createdAt,
      number: collabVersions.number,
      name: collabVersions.name,
    })
    .from(collabFinalAttempts)
    .innerJoin(collabVersions, eq(collabVersions.id, collabFinalAttempts.versionId))
    .where(
      and(
        inArray(collabFinalAttempts.projectId, projectIds),
        eq(collabFinalAttempts.state, "done"),
        eq(collabFinalAttempts.targetRef, MAIN_REF),
      ),
    );
  const out = new Map<string, { versionId: string; number: string; name: string; finalizedAt: string; commitOid: string }>();
  const at = new Map<string, number>();
  for (const r of rows) {
    const t = new Date(r.finishedAt ?? r.createdAt).getTime();
    if ((at.get(r.projectId) ?? -Infinity) >= t) continue;
    at.set(r.projectId, t);
    out.set(r.projectId, {
      versionId: r.versionId,
      number: r.number,
      name: r.name,
      finalizedAt: new Date(r.finishedAt ?? r.createdAt).toISOString(),
      commitOid: r.newOid,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// 请求体校验

export function parseDescription(raw: unknown): DescriptionItem[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > COLLAB_FIELD_LIMITS.descriptionItems) return null;
  const out: DescriptionItem[] = [];
  for (const it of raw) {
    if (typeof it !== "object" || it === null) return null;
    const { kind, text } = it as Record<string, unknown>;
    if (typeof text !== "string" || !text.trim() || text.length > COLLAB_FIELD_LIMITS.descriptionText) return null;
    if (kind !== undefined && kind !== "新增" && kind !== "调整" && kind !== "修复") return null;
    out.push(kind ? { kind, text: text.trim() } : { text: text.trim() });
  }
  return out;
}

export function parseName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  return s && s.length <= COLLAB_FIELD_LIMITS.versionName ? s : null;
}

export function parseGoal(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || raw.length > COLLAB_FIELD_LIMITS.goal) return null;
  return raw.trim();
}

export function parseOpId(raw: unknown): string | null {
  return typeof raw === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(raw) ? raw : null;
}

export function parseRev(raw: unknown): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : null;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new CollabError("validation_error", "invalid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new CollabError("validation_error", "body must be JSON object");
  }
  return body as Record<string, unknown>;
}
