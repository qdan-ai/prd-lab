import { handleCollabPreview } from "../../../../../../lib/collab/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /c/<签名>/<pid>/<oid>/<路径>：协同项目预览（设计 T7 / D12）。
 * 实现见 lib/collab/handler.ts；路径直接从请求 URL 解析（含百分号解码），不依赖路由参数的解码方式。
 */
export async function GET(request: Request): Promise<Response> {
  return handleCollabPreview(request);
}
