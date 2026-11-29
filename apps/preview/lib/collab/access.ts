import { and, eq, isNull } from "drizzle-orm";
import {
  canReadCollabOnline,
  db,
  getCollabMembership,
  getCollabProject,
  projects,
  shareLinks,
  users,
  versions,
  type CollabPreviewSubject,
} from "@prd-lab/core";

/**
 * `/c` 每次请求的主体复核（设计 T7）：签名只证明「签发时可读」，每次请求仍按当前状态判断。
 *   - 用户主体：账号未归档；协同项目存在、未归档、仓库就绪；且当前仍可在站内读（team 可见或有效成员）。
 *     移除成员、项目改 private 后，下一次请求即拒绝。
 *   - 分享主体：链接存在且未撤销、密码版本 pv 与签发时一致、链接绑定的正是该项目的系统方案，
 *     方案与项目未归档。项目 private/team 不影响分享主体（分享独立授权）。
 */
export async function collabSubjectAllowed(pid: string, sub: CollabPreviewSubject): Promise<boolean> {
  if (sub.kind === "user") {
    const [account] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, sub.userId), isNull(users.archivedAt)))
      .limit(1);
    if (!account) return false;
    const project = await getCollabProject(pid);
    if (!project || project.repoStatus !== "ready") return false;
    return canReadCollabOnline(project, await getCollabMembership(pid, sub.userId));
  }
  if (sub.kind === "share") {
    const [row] = await db
      .select({
        revokedAt: shareLinks.revokedAt,
        passwordVersion: shareLinks.passwordVersion,
        kind: projects.kind,
      })
      .from(shareLinks)
      .innerJoin(versions, eq(versions.id, shareLinks.versionId))
      .innerJoin(projects, eq(projects.id, versions.projectId))
      .where(
        and(
          eq(shareLinks.id, sub.shareId),
          eq(versions.projectId, pid),
          isNull(versions.archivedAt),
          isNull(projects.archivedAt),
        ),
      )
      .limit(1);
    if (!row || row.kind !== "collab" || row.revokedAt !== null || row.passwordVersion !== sub.pv) return false;
    const project = await getCollabProject(pid);
    return !!project && project.repoStatus === "ready";
  }
  return false;
}
