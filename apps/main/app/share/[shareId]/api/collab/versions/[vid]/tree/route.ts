import { visitorApi, visitorTree } from "@/lib/collab/share";

type Ctx = { params: Promise<{ shareId: string; vid: string }> };

/** GET /share/:shareId/api/collab/versions/:vid/tree?path=：访客按版本读目录。 */
export async function GET(request: Request, { params }: Ctx) {
  const { shareId, vid } = await params;
  return visitorApi(shareId, (c) => visitorTree(c, vid, new URL(request.url)));
}
