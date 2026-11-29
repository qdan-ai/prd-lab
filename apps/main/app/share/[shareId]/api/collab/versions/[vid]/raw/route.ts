import { visitorApi, visitorRaw } from "@/lib/collab/share";

type Ctx = { params: Promise<{ shareId: string; vid: string }> };

/** GET /share/:shareId/api/collab/versions/:vid/raw?path=：访客按版本读文件原文（主站域名下不可执行）。 */
export async function GET(request: Request, { params }: Ctx) {
  const { shareId, vid } = await params;
  return visitorApi(shareId, (c) => visitorRaw(c, vid, new URL(request.url)));
}
