import { visitorApi, visitorVersionDetail } from "@/lib/collab/share";

type Ctx = { params: Promise<{ shareId: string; vid: string }> };

/** GET /share/:shareId/api/collab/versions/:vid：访客版本卡；已放弃或别项目版本 404（页面回列表）。 */
export async function GET(_request: Request, { params }: Ctx) {
  const { shareId, vid } = await params;
  return visitorApi(shareId, (c) => visitorVersionDetail(c, vid));
}
