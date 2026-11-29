import { collabApi } from "@/lib/collab/route";
import { abandonVersion } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** POST /api/collab/v1/versions/:vid/abandon：放弃 { expectedRev? }（作者或项目创建者；仅草稿、待审核）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => abandonVersion(session, vid, request));
}
