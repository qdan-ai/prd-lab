import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  canManageCollabMembers,
  COLLAB_CONTRACT_VERSION,
  db,
  isUuid,
  projectMembers,
  users,
  type CollabMember,
} from "@prd-lab/core";
import { listMemberCandidates } from "@prd-lab/core/repo";
import type { Session } from "@/lib/api/auth-guard";
import { isPgError, PG_UNIQUE_VIOLATION } from "@/lib/api/pg-errors";
import { CollabError, loadReadableProject, readJsonBody, requireMember, type ProjectAccess } from "./service";

/**
 * 协同项目成员（设计 D3 / P6）：复用 project_members，语义同仓库团队但没有「开启团队」步骤。
 * 列表：当前成员可看；加入 / 改角色 / 移除：仅 lead（项目创建者），lead 自己的角色不能改、不能被移除。
 */

const CV = COLLAB_CONTRACT_VERSION;

async function listActive(pid: string): Promise<CollabMember[]> {
  const rows = await db
    .select({ userId: projectMembers.userId, name: users.name, role: projectMembers.role, addedAt: projectMembers.addedAt })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, pid), isNull(projectMembers.removedAt)))
    .orderBy(asc(projectMembers.addedAt));
  return rows.map((r) => ({ userId: r.userId, name: r.name, role: r.role, addedAt: new Date(r.addedAt).toISOString() }));
}

function requireLead(access: ProjectAccess): void {
  requireMember(access);
  if (!canManageCollabMembers(access.membership)) throw new CollabError("forbidden_role", "只有项目负责人可以管理成员");
}

function parseRole(raw: unknown): "admin" | "member" {
  if (raw !== "admin" && raw !== "member") throw new CollabError("validation_error", "role must be admin or member");
  return raw;
}

export async function listMembers(session: Session, pid: string): Promise<Response> {
  const access = await loadReadableProject(pid, session.userId);
  requireMember(access);
  return Response.json({ contractVersion: CV, members: await listActive(pid) });
}

/** GET /projects/:pid/member-candidates：站内全部有效账号与是否已是成员，供创建者选人（与加人同一道门）。 */
export async function listCandidates(session: Session, pid: string): Promise<Response> {
  const access = await loadReadableProject(pid, session.userId);
  requireLead(access);
  const users = (await listMemberCandidates(pid)).map((u) => ({ id: u.id, name: u.name, isMember: u.inTeam }));
  return Response.json({ contractVersion: CV, users });
}

/** POST { name | userId, role } 按账号名或用户 ID 加人。 */
export async function addMember(session: Session, pid: string, request: Request): Promise<Response> {
  const access = await loadReadableProject(pid, session.userId);
  requireLead(access);
  const body = await readJsonBody(request);
  const role = parseRole(body.role ?? "member");
  let where;
  if (typeof body.userId === "string" && isUuid(body.userId)) where = eq(users.id, body.userId);
  else if (typeof body.name === "string" && body.name.trim()) where = eq(users.name, body.name.trim());
  else throw new CollabError("validation_error", "name or userId required");
  const [user] = await db.select({ id: users.id, archivedAt: users.archivedAt }).from(users).where(where).limit(1);
  if (!user || user.archivedAt) throw new CollabError("not_found", "没有这个账号");
  try {
    await db.insert(projectMembers).values({ id: randomUUID(), projectId: pid, userId: user.id, role, addedBy: session.userId });
  } catch (e) {
    if (isPgError(e, PG_UNIQUE_VIOLATION)) throw new CollabError("name_conflict", "该账号已是项目成员");
    throw e;
  }
  const member = (await listActive(pid)).find((m) => m.userId === user.id)!;
  return Response.json({ contractVersion: CV, member }, { status: 201 });
}

async function targetMember(access: ProjectAccess, uid: string) {
  if (!isUuid(uid)) throw new CollabError("not_found");
  if (uid === access.project.ownerId) throw new CollabError("forbidden_role", "项目负责人（创建者）的角色不能修改或移除");
  const [row] = await db
    .select({ id: projectMembers.id })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, access.project.id), eq(projectMembers.userId, uid), isNull(projectMembers.removedAt)))
    .limit(1);
  if (!row) throw new CollabError("not_found", "该账号不是项目成员");
  return row;
}

export async function updateMemberRole(session: Session, pid: string, uid: string, request: Request): Promise<Response> {
  const access = await loadReadableProject(pid, session.userId);
  requireLead(access);
  const body = await readJsonBody(request);
  const role = parseRole(body.role);
  const row = await targetMember(access, uid);
  await db.update(projectMembers).set({ role }).where(eq(projectMembers.id, row.id));
  const member = (await listActive(pid)).find((m) => m.userId === uid)!;
  return Response.json({ contractVersion: CV, member });
}

/** 移除只写 removed_at：之后 Git、API、预览的下一次请求即按非成员处理（设计 AC-14）。 */
export async function removeMember(session: Session, pid: string, uid: string): Promise<Response> {
  const access = await loadReadableProject(pid, session.userId);
  requireLead(access);
  const row = await targetMember(access, uid);
  await db
    .update(projectMembers)
    .set({ removedAt: new Date(), removedBy: session.userId })
    .where(and(eq(projectMembers.id, row.id), isNull(projectMembers.removedAt)));
  return Response.json({ contractVersion: CV, removed: uid });
}
