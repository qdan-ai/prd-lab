import { and, eq, isNull } from "drizzle-orm";
import { db, getTeamAccess, projects, roleAtLeast, versions, type TeamAccess } from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard"; // import type 避免运行时循环依赖

/** Editing and deletion are creator-only, independent of site or collaboration roles. */
export function canEditProject(
  target: { ownerId: string },
  session: Pick<Session, "userId">,
): boolean {
  return target.ownerId === session.userId;
}

/**
 * 管理分享（建链接、改密码、去密码、撤销，以及网页分享框读链接）：创建者；
 * 已开启团队协作的项目里，另给未移除的负责人、管理员。角色每次现查（`getTeamAccess`），在入口判断。
 * 团队项目的项目级链接，未移除的成员都可读（`requireRepoShareReader`，`@/lib/repo/route-helpers`）。
 */
export async function canManageProjectShares(
  target: { projectId: string; ownerId: string },
  session: Pick<Session, "userId">,
): Promise<boolean> {
  if (target.ownerId === session.userId) return true;
  return canManageSharesWith(target, session, await getTeamAccess(target.projectId, session.userId));
}

/** 同 {@link canManageProjectShares}，用调用方已查到的团队身份（`getTeamAccess` 的结果）判断。 */
export function canManageSharesWith(
  target: { ownerId: string },
  session: Pick<Session, "userId">,
  access: TeamAccess | null,
): boolean {
  if (target.ownerId === session.userId) return true;
  return access?.enabled === true && access.role !== null && roleAtLeast(access.role, "admin");
}

/** Evaluate against the locked/current project row, not a client-supplied visibility. */
export function canChangeProjectVisibility(
  target: { ownerId: string; visibility: "private" | "team" },
  session: Pick<Session, "userId" | "isAdmin">,
  visibility: "private" | "team",
): boolean {
  return target.ownerId === session.userId ||
    (session.isAdmin && target.visibility === "team" && visibility === "private");
}

/**
 * 判断指定项目是否归属指定用户（owner）。
 * 仅查未归档项目。
 */
export async function isProjectOwner(projectId: string, userId: string): Promise<boolean> {
  const rows = await db
    .select({ ownerId: projects.ownerId })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.archivedAt)))
    .limit(1);
  return rows[0]?.ownerId === userId;
}

/**
 * 拿到 version 所属项目的 owner_id；找不到 / 已归档返回 null。
 */
export async function getVersionOwnerId(versionId: string): Promise<string | null> {
  const rows = await db
    .select({ ownerId: projects.ownerId })
    .from(versions)
    .innerJoin(projects, eq(versions.projectId, projects.id))
    .where(
      and(
        eq(versions.id, versionId),
        isNull(versions.archivedAt),
        isNull(projects.archivedAt),
      ),
    )
    .limit(1);
  return rows[0]?.ownerId ?? null;
}
