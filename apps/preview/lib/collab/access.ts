import { and, eq, isNull } from "drizzle-orm";
import {
  canReadProject,
  db,
  getCollabProject,
  projects,
  shareLinks,
  versions,
  type CollabPreviewSubject,
} from "@prd-lab/core";

/**
 * `/c` 每次请求的主体复核（设计 T7 / v4.1 方案 A）：签名只证明「签发时可读」，每次请求仍按当前状态判断。
 *   - 用户主体：协同项目存在、未归档、仓库就绪；且当前仍可在站内读（`canReadProject` 统一校验账号未归档与部门/可见范围/成员身份）。
 *     移除成员、收回可见范围、项目改 private 或账号归档后，下一次请求即拒绝。
 *   - 分享主体：链接存在且未撤销、密码版本 pv 与签发时一致、链接绑定的正是该项目的系统方案，
 *     方案与项目未归档。项目部门与 private/team 不影响分享主体（分享独立授权）。
 */
export async function collabSubjectAllowed(pid: string, sub: CollabPreviewSubject): Promise<boolean> {
  if (sub.kind === "user") {
    const project = await getCollabProject(pid);
    if (!project || project.repoStatus !== "ready") return false;
    return canReadProject(pid, sub.userId);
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
