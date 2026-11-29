import { requestOrigin } from "@/lib/api/request-origin";
import { collabApi } from "@/lib/collab/route";
import { versionPreviewLink } from "@/lib/collab/content";

type Ctx = { params: Promise<{ vid: string }> };

/** POST /api/collab/v1/versions/:vid/preview-link { path? }：签发预览签名地址（设计 T7）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => versionPreviewLink(session, vid, request, requestOrigin(request)));
}
