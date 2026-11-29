import { collabApi } from "@/lib/collab/route";
import { versionTree } from "@/lib/collab/content";

type Ctx = { params: Promise<{ vid: string }> };

/** GET /api/collab/v1/versions/:vid/tree：按版本读目录 ?path=。 */
export async function GET(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => versionTree(session, vid, new URL(request.url)));
}
