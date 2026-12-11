import { and, eq, isNull, sql } from "drizzle-orm";
import {
  canManageCollabShares,
  canReadProject,
  COLLAB_CONTRACT_VERSION,
  db,
  generateShareId,
  getCollabMembership,
  getCollabProject,
  hashPassword,
  isCollabEnabled,
  parseCollabPreviewPath,
  projects,
  shareLinks,
  versions,
  type CollabProjectRow,
  type VisitorVersionListResponse,
} from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { isPgError, PG_UNIQUE_VIOLATION } from "@/lib/api/pg-errors";
import { getShareSession, type ShareSessionOk } from "@/lib/share/share-session";
import { GatewayRpcError } from "./gateway-client";
import { rawResponse, readPreviewPath, signPreviewLink, treeResponse } from "./content";
import { collabErrorResponse } from "./errors";
import {
  buildVisitorCard,
  CollabError,
  groupCards,
  listVersionRows,
  loadReadableProject,
  loadGitContext,
  loadVersionRow,
  visibleOid,
  visibleOids,
  type GitContext,
  type VersionRow,
} from "./service";

/**
 * 协同项目的项目级分享（设计 D9 / P8）：复用系统方案 + share_links 与 /share/{shareId} 的会话逻辑，
 * 只在现有入口加 collab 分支。管理权限 lead/admin（canManageCollabShares）；访客看版本列表与内容，
 * 不看提交记录、退回原因、成员信息，不能拉取 Git。功能开关关闭时协同项目的分享一律按不存在处理。
 */

const CV = COLLAB_CONTRACT_VERSION;

/** 方案是否为某协同项目的系统方案（含已归档项目，由调用方判断）；不是返回 null。 */
export async function collabProjectOfVersion(versionId: string): Promise<CollabProjectRow | null> {
  const rows = await db
    .select({ projectId: versions.projectId, kind: projects.kind })
    .from(versions)
    .innerJoin(projects, eq(projects.id, versions.projectId))
    .where(eq(versions.id, versionId))
    .limit(1);
  if (rows[0]?.kind !== "collab") return null;
  return getCollabProject(rows[0].projectId);
}

async function collabProjectOfShare(shareId: string): Promise<CollabProjectRow | null> {
  const rows = await db.select({ versionId: shareLinks.versionId }).from(shareLinks).where(eq(shareLinks.id, shareId)).limit(1);
  return rows[0] ? collabProjectOfVersion(rows[0].versionId) : null;
}

// ---------------------------------------------------------------------------------------------
// 分享管理分支（/api/v1/versions/[vid]/shares、/api/v1/shares/[shareId]）

type ShareView = { shareId: string; createdAt: Date; passwordVersion: number; hasPassword: boolean };

/** 响应体：给了 origin（协同接口 /api/collab/v1/projects/:pid/share）时带 contractVersion 与访客入口 url；旧路径不变。 */
function shareBody(share: ShareView | null, origin?: string) {
  if (origin === undefined) return { share };
  return { contractVersion: CV, share: share && { ...share, url: `${origin}/share/${share.shareId}` } };
}

async function shareView(where: ReturnType<typeof and>): Promise<ShareView | null> {
  const [row] = await db
    .select({
      id: shareLinks.id,
      createdAt: shareLinks.createdAt,
      passwordVersion: shareLinks.passwordVersion,
      passwordHash: shareLinks.passwordHash,
    })
    .from(shareLinks)
    .where(where)
    .limit(1);
  return row
    ? { shareId: row.id, createdAt: row.createdAt, passwordVersion: row.passwordVersion, hasPassword: row.passwordHash !== null }
    : null;
}

/** 协同项目分享的管理权限：不可读 → not_found；可读但不是 lead/admin → forbidden_role。 */
async function shareManagerCheck(project: CollabProjectRow, session: Pick<Session, "userId">): Promise<Response | null> {
  if (!isCollabEnabled() || project.archivedAt) return errorResponse("not_found");
  if (!(await canReadProject(project.id, session.userId))) return errorResponse("not_found");
  const membership = await getCollabMembership(project.id, session.userId);
  if (canManageCollabShares(membership)) return null;
  return errorResponse("forbidden_role", "只有项目负责人或管理员可以管理分享");
}

function parsePassword(body: unknown): { ok: true; password?: string } | { ok: false; message: string } {
  if (typeof body !== "object" || body === null) return { ok: false, message: "body must be JSON object" };
  const b = body as Record<string, unknown>;
  if (b.password === undefined || b.password === null || b.password === "") return { ok: true };
  if (typeof b.password !== "string") return { ok: false, message: "password must be string" };
  if (b.password.length < 6 || b.password.length > 200) return { ok: false, message: "password length must be 6..200" };
  return { ok: true, password: b.password };
}

async function readBody(request: Request): Promise<unknown | Response> {
  try {
    return await request.json();
  } catch {
    return errorResponse("validation_error", "invalid JSON");
  }
}

/** GET /api/v1/versions/:vid/shares 的 collab 分支；不是协同项目返回 null（走原逻辑）。 */
export async function collabSharesGet(vid: string, session: Session, origin?: string): Promise<Response | null> {
  const project = await collabProjectOfVersion(vid);
  if (!project) return null;
  const denied = await shareManagerCheck(project, session);
  if (denied) return denied;
  return Response.json(shareBody(await shareView(and(eq(shareLinks.versionId, vid), isNull(shareLinks.revokedAt))), origin));
}

/** POST /api/v1/versions/:vid/shares 的 collab 分支：一个协同项目最多一条有效分享。 */
export async function collabSharesPost(vid: string, session: Session, request: Request, origin?: string): Promise<Response | null> {
  const project = await collabProjectOfVersion(vid);
  if (!project) return null;
  const denied = await shareManagerCheck(project, session);
  if (denied) return denied;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = parsePassword(body);
  if (!parsed.ok) return errorResponse("validation_error", parsed.message);
  const id = generateShareId();
  try {
    await db.insert(shareLinks).values({
      id,
      versionId: vid,
      passwordHash: parsed.password ? await hashPassword(parsed.password) : null,
      passwordVersion: 1,
      createdBy: session.userId,
    });
  } catch (e) {
    if (isPgError(e, PG_UNIQUE_VIOLATION)) return errorResponse("share_already_exists");
    throw e;
  }
  return Response.json(shareBody(await shareView(and(eq(shareLinks.id, id))), origin), { status: 201 });
}

async function loadCollabShare(shareId: string, session: Session) {
  const project = await collabProjectOfShare(shareId);
  if (!project) return null;
  const denied = await shareManagerCheck(project, session);
  if (denied) return { denied };
  const [row] = await db.select({ revokedAt: shareLinks.revokedAt }).from(shareLinks).where(eq(shareLinks.id, shareId)).limit(1);
  if (!row) return { denied: errorResponse("share_not_found") };
  if (row.revokedAt !== null) return { denied: errorResponse("share_revoked") };
  return { denied: null };
}

/** PATCH /api/v1/shares/:shareId 的 collab 分支：{ action: "set", password } 改密码（pv+1）/ { action: "remove" }。 */
export async function collabSharePatch(shareId: string, session: Session, request: Request, origin?: string): Promise<Response | null> {
  const lookup = await loadCollabShare(shareId, session);
  if (!lookup) return null;
  if (lookup.denied) return lookup.denied;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  let set: Record<string, unknown>;
  if (b.action === "set") {
    if (typeof b.password !== "string" || b.password.length < 6 || b.password.length > 200) {
      return errorResponse("validation_error", "password length must be 6..200");
    }
    set = { passwordHash: await hashPassword(b.password), passwordVersion: sql`${shareLinks.passwordVersion} + 1` };
  } else if (b.action === "remove") {
    set = { passwordHash: null };
  } else {
    return errorResponse("validation_error", 'action must be "set" or "remove"');
  }
  await db.update(shareLinks).set(set).where(and(eq(shareLinks.id, shareId), isNull(shareLinks.revokedAt)));
  const share = await shareView(and(eq(shareLinks.id, shareId), isNull(shareLinks.revokedAt)));
  if (!share) return errorResponse("share_not_found");
  return Response.json(shareBody(share, origin));
}

/** DELETE /api/v1/shares/:shareId 的 collab 分支：撤销（写 revoked_at）。 */
export async function collabShareDelete(shareId: string, session: Session): Promise<Response | null> {
  const lookup = await loadCollabShare(shareId, session);
  if (!lookup) return null;
  if (lookup.denied) return lookup.denied;
  await db.update(shareLinks).set({ revokedAt: new Date() }).where(and(eq(shareLinks.id, shareId), isNull(shareLinks.revokedAt)));
  return new Response(null, { status: 204 });
}

/**
 * /api/collab/v1/projects/:pid/share（GET / POST / PATCH / DELETE）：按项目管理分享，不必知道系统方案 ID，
 * 与旧路径同一套逻辑与权限（lead/admin）。PATCH / DELETE 作用于当前有效链接，没有则 share_not_found。
 */
export async function collabProjectShare(session: Session, pid: string, request: Request, origin: string): Promise<Response> {
  const access = await loadReadableProject(pid, session.userId);
  const vid = access.systemVersionId;
  if (request.method === "GET") return (await collabSharesGet(vid, session, origin))!;
  if (request.method === "POST") return (await collabSharesPost(vid, session, request, origin))!;
  const denied = await shareManagerCheck((await collabProjectOfVersion(vid))!, session);
  if (denied) return denied;
  const [active] = await db
    .select({ id: shareLinks.id })
    .from(shareLinks)
    .where(and(eq(shareLinks.versionId, vid), isNull(shareLinks.revokedAt)))
    .limit(1);
  if (!active) return errorResponse("share_not_found");
  if (request.method === "PATCH") return (await collabSharePatch(active.id, session, request, origin))!;
  return (await collabShareDelete(active.id, session))!;
}

// ---------------------------------------------------------------------------------------------
// 访客（/share/[shareId]/...）

export type VisitorContext = { session: ShareSessionOk; project: CollabProjectRow };

/**
 * 访客数据接口的入口：分享会话（撤销 410 / 无密码放行 / 密码 cookie 与 pv）+ 必须是协同项目的系统方案。
 * 访客链接独立授权，与项目 private/team 无关（设计 P6）。功能开关关闭时按链接不存在处理。
 */
export async function visitorContext(shareId: string): Promise<VisitorContext | Response> {
  const session = await getShareSession(shareId);
  if (session.kind === "revoked") return errorResponse("share_revoked");
  if (session.kind === "not_found") return errorResponse("share_not_found");
  const project = await collabProjectOfVersion(session.kind === "ok" ? session.versionId : (await shareVersionId(shareId)) ?? "");
  if (!project || !isCollabEnabled() || project.archivedAt) return errorResponse("share_not_found");
  if (session.kind === "invalid") return errorResponse("unauthorized");
  return { session, project };
}

async function shareVersionId(shareId: string): Promise<string | null> {
  const [row] = await db.select({ versionId: shareLinks.versionId }).from(shareLinks).where(eq(shareLinks.id, shareId)).limit(1);
  return row?.versionId ?? null;
}

/** 访客路由的统一包装：不缓存，业务 / gateway 错误转标准响应。 */
export async function visitorApi(shareId: string, run: (c: VisitorContext) => Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    const c = await visitorContext(shareId);
    res = c instanceof Response ? c : await run(c);
  } catch (e) {
    res = collabErrorResponse(e);
  }
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

function requireReadyVisitor(c: VisitorContext): void {
  if (c.project.repoStatus !== "ready") throw new CollabError("repo_not_ready", "项目还没有初始化完成");
}

/** 访客可见的版本：本项目、未放弃。不满足一律 not_found（`?version=` 指向已放弃或别项目版本 → 页面回列表）。 */
export async function visitorVersion(c: VisitorContext, vid: string): Promise<{ version: VersionRow; ctx: GitContext }> {
  requireReadyVisitor(c);
  const version = await loadVersionRow(vid);
  if (!version || version.projectId !== c.project.id || version.state === "abandoned") throw new CollabError("not_found");
  return { version, ctx: await loadGitContext(c.project.id) };
}

export async function visitorVersionList(c: VisitorContext): Promise<Response> {
  const rows = (await listVersionRows(c.project.id)).filter((v) => v.state !== "abandoned");
  if (rows.length === 0 || c.project.repoStatus !== "ready") {
    const empty: VisitorVersionListResponse = { contractVersion: CV, project: { name: c.project.name }, versions: [] };
    return Response.json(empty);
  }
  const ctx = await loadGitContext(c.project.id);
  const body: VisitorVersionListResponse = {
    contractVersion: CV,
    project: { name: c.project.name },
    versions: groupCards(rows.map((v) => buildVisitorCard(v, ctx))),
  };
  return Response.json(body);
}

export async function visitorVersionDetail(c: VisitorContext, vid: string): Promise<Response> {
  const { version, ctx } = await visitorVersion(c, vid);
  return Response.json({ contractVersion: CV, project: { name: c.project.name }, version: buildVisitorCard(version, ctx) });
}

export async function visitorTree(c: VisitorContext, vid: string, url: URL): Promise<Response> {
  const { version, ctx } = await visitorVersion(c, vid);
  return treeResponse(c.project.id, visibleOid(version, ctx), url.searchParams.get("path"));
}

export async function visitorRaw(c: VisitorContext, vid: string, url: URL): Promise<Response> {
  const { version, ctx } = await visitorVersion(c, vid);
  return rawResponse(c.project.id, visibleOid(version, ctx), url.searchParams.get("path"));
}

/** POST /share/:shareId/api/collab/versions/:vid/preview-link：主体 share:<shareId>:<pv>。 */
export async function visitorPreviewLink(c: VisitorContext, vid: string, request: Request, origin: string): Promise<Response> {
  const path = await readPreviewPath(request);
  const { version, ctx } = await visitorVersion(c, vid);
  const link = signPreviewLink({
    pid: c.project.id,
    oid: visibleOid(version, ctx),
    sub: { kind: "share", shareId: c.session.shareId, pv: c.session.pv },
    origin,
    path,
  });
  return Response.json({ contractVersion: CV, ...link });
}

/**
 * 访客续期（/share/:shareId/preview-refresh?cpid=<pid>&next=/c/…）的 collab 分支：
 * 分享会话有效、链接绑定的正是该协同项目、提交仍是访客可见的提交 → 签新地址 302 回预览站；否则回分享页。
 */
export async function visitorPreviewRefresh(session: ShareSessionOk, cpid: string, rawNext: string | null, origin: string): Promise<string | null> {
  if (!isCollabEnabled()) return null;
  const project = await collabProjectOfVersion(session.versionId);
  if (!project || project.id !== cpid || project.archivedAt || project.repoStatus !== "ready") return null;
  const parsed = parseNext(rawNext);
  if (!parsed || parsed.pid !== cpid) return null;
  try {
    const [rows, ctx] = await Promise.all([listVersionRows(cpid), loadGitContext(cpid)]);
    if (!visibleOids(rows, ctx, { includeAbandoned: false }).has(parsed.oid)) return null;
  } catch (e) {
    if (e instanceof GatewayRpcError) return null;
    throw e;
  }
  return resignedUrl(parsed, { kind: "share", shareId: session.shareId, pv: session.pv }, origin);
}

/** 续期的 next：只接受预览站 /c 路径（≤2048、无控制字符）；目标 origin 只取本站配置。 */
export function parseNext(rawNext: string | null) {
  // eslint-disable-next-line no-control-regex
  if (!rawNext || rawNext.length > 2048 || /[\x00-\x1f\x7f]/.test(rawNext)) return null;
  return parseCollabPreviewPath(rawNext);
}

export function resignedUrl(
  parsed: NonNullable<ReturnType<typeof parseNext>>,
  sub: Parameters<typeof signPreviewLink>[0]["sub"],
  origin: string,
): string {
  const link = signPreviewLink({ pid: parsed.pid, oid: parsed.oid, sub, origin, path: "" });
  // signPreviewLink 给出以 / 结尾的根地址，换上原路径与查询
  return `${link.url.replace(/\/$/, "")}${parsed.rest}`;
}

