import { collabApi } from "@/lib/collab/route";
import { approveVersion } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** POST /api/collab/v1/versions/:vid/approve：通过 { opId, expectedRev }（仅项目创建者）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => approveVersion(session, vid, request));
}
