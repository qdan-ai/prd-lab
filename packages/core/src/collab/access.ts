import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { collabRepos, projectMembers, projects } from "../db/schema";
import type { CollabRole } from "./api-contract";

/**
 * 协同项目的项目与成员读取（设计 D3 / P6）。主站与 git-gateway 共用，保证同一口径。
 * 角色沿用 project_members：lead = 项目创建者（恒为 owner），admin，member。站点管理员不自动成为成员。
 */

export type CollabProjectRow = {
  id: string;
  name: string;
  ownerId: string;
  visibility: "private" | "team";
  archivedAt: Date | null;
  repoStatus: "initializing" | "ready" | "failed" | null;
};

/** 读取 kind=collab 的项目（含已归档，由调用方判断）；不是协同项目返回 null。 */
export async function getCollabProject(projectId: string): Promise<CollabProjectRow | null> {
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      ownerId: projects.ownerId,
      visibility: projects.visibility,
      archivedAt: projects.archivedAt,
      kind: projects.kind,
      repoStatus: collabRepos.status,
    })
    .from(projects)
    .leftJoin(collabRepos, eq(collabRepos.projectId, projects.id))
    .where(eq(projects.id, projectId))
    .limit(1);
  const r = rows[0];
  if (!r || r.kind !== "collab") return null;
  return { id: r.id, name: r.name, ownerId: r.ownerId, visibility: r.visibility, archivedAt: r.archivedAt, repoStatus: r.repoStatus };
}

export type CollabMembership =
  | { status: "member"; role: CollabRole }
  | { status: "removed" }
  | { status: "none" };

/** 当前成员身份：在册返回角色；曾是成员已移除返回 removed（Git 403）；从未是成员 none（Git 404）。 */
export async function getCollabMembership(projectId: string, userId: string): Promise<CollabMembership> {
  const rows = await db
    .select({ role: projectMembers.role, removedAt: projectMembers.removedAt })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  const active = rows.find((r) => r.removedAt === null);
  if (active) return { status: "member", role: active.role };
  if (rows.length > 0) return { status: "removed" };
  return { status: "none" };
}

/** 站内在线读：未归档且（team 可见，或当前有效成员）。站点管理员不例外。 */
export function canReadCollabOnline(project: CollabProjectRow, membership: CollabMembership): boolean {
  if (project.archivedAt) return false;
  return project.visibility === "team" || membership.status === "member";
}

/** Git 拉取与推送的前提：当前有效成员（team 非成员也不行）。 */
export function canUseCollabGit(project: CollabProjectRow, membership: CollabMembership): boolean {
  return !project.archivedAt && project.repoStatus === "ready" && membership.status === "member";
}

/** 审核（通过/退回）只有项目创建者（设计 D5）。 */
export function canReviewCollab(project: CollabProjectRow, userId: string): boolean {
  return project.ownerId === userId;
}

/** 分享管理：lead / admin（2026-11-25 确认）。 */
export function canManageCollabShares(membership: CollabMembership): boolean {
  return membership.status === "member" && (membership.role === "lead" || membership.role === "admin");
}

/** 成员管理：仅 lead。 */
export function canManageCollabMembers(membership: CollabMembership): boolean {
  return membership.status === "member" && membership.role === "lead";
}

/** 已在册的成员查询条件，供列表类查询复用。 */
export function activeMemberOf(projectId: string, userId: string) {
  return and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId), isNull(projectMembers.removedAt));
}
