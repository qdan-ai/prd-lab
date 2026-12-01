import { requestOrigin } from "@/lib/api/request-origin";
import { collabApi } from "@/lib/collab/route";
import { collabProjectShare } from "@/lib/collab/share";

type Ctx = { params: Promise<{ pid: string }> };

/**
 * /api/collab/v1/projects/:pid/share：项目级分享链接（创建者与管理员）。
 * GET 当前有效链接（没有为 null）；POST { password? } 新建；PATCH { action: "set", password } | { action: "remove" } 改密码；
 * DELETE 撤销（204）。与旧路径 /api/v1/versions/{systemVersionId}/shares 同一套逻辑，响应多带访客入口 url。
 */
async function handle(request: Request, { params }: Ctx) {
  const { pid } = await params;
  return collabApi((session) => collabProjectShare(session, pid, request, requestOrigin(request)));
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
