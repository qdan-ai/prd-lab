import { visitorApi, visitorVersionList } from "@/lib/collab/share";

type Ctx = { params: Promise<{ shareId: string }> };

/** GET /share/:shareId/api/collab/versions：访客版本列表（含草稿、待审核；不含已放弃、提交记录与退回原因）。 */
export async function GET(_request: Request, { params }: Ctx) {
  const { shareId } = await params;
  return visitorApi(shareId, (c) => visitorVersionList(c));
}
