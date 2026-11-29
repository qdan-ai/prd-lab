import { COLLAB_REQUIRES_NEW_CLIENT_MESSAGE } from "@prd-lab/core";
import { errorResponse } from "@/lib/api/errors";

/**
 * 旧接口（方案 / 快照 / 导出 / zip 上传）碰到协同项目：一律拒绝且不做任何改动，提示升级客户端。
 * 只在旧接口已有的 `kind === "repo"` 分支旁加这一支，upload / repo 的执行路径保持不变（设计 D13）。
 */
export function collabRequiresNewClient(): Response {
  return errorResponse("collab_requires_new_client", COLLAB_REQUIRES_NEW_CLIENT_MESSAGE);
}
