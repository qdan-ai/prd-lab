import { collabApi } from "@/lib/collab/route";
import { withdrawVersion } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** POST /api/collab/v1/versions/:vid/withdraw：撤回待审核 { expectedRev? }（作者）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => withdrawVersion(session, vid, request));
}
