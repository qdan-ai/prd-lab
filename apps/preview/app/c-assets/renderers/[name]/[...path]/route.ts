import { handleCollabAsset } from "../../../../../lib/collab/assets";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ name: string; path: string[] }> };

/** GET /c-assets/renderers/<name>/<路径>：协同项目 renderer 静态资源（设计 T7 / D13），实现见 lib/collab/assets.ts。 */
export async function GET(_request: Request, { params }: Ctx): Promise<Response> {
  const { name, path } = await params;
  return handleCollabAsset(name, path ?? []);
}
