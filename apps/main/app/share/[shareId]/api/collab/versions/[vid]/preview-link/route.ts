import { requestOrigin } from "@/lib/api/request-origin";
import { visitorApi, visitorPreviewLink } from "@/lib/collab/share";

type Ctx = { params: Promise<{ shareId: string; vid: string }> };

/** POST /share/:shareId/api/collab/versions/:vid/preview-link { path? }：签发访客预览签名地址（主体 share:<id>:<pv>）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { shareId, vid } = await params;
  return visitorApi(shareId, (c) => visitorPreviewLink(c, vid, request, requestOrigin(request)));
}
