import { isCollabEnabled, isUuid } from "@prd-lab/core";
import { collabProjectOfVersion } from "@/lib/collab/share";

/**
 * /share/[shareId]/login 的协同项目分支（设计 D9 / P8）。访客页面本身见 collab-share-page.tsx。
 */

/** 登录页的 collab 分支：返回登录后回到的内容地址；不是协同项目 null；功能开关关闭或项目归档 "hidden"。 */
export async function collabLoginTarget(
  shareId: string,
  versionId: string,
  version: string | string[] | undefined,
): Promise<string | "hidden" | null> {
  const project = await collabProjectOfVersion(versionId);
  if (!project) return null;
  if (!isCollabEnabled() || project.archivedAt) return "hidden";
  return `/share/${shareId}${typeof version === "string" && isUuid(version) ? `?version=${version}` : ""}`;
}
