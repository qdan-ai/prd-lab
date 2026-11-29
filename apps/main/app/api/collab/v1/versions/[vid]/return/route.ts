import { collabApi } from "@/lib/collab/route";
import { returnVersion } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** POST /api/collab/v1/versions/:vid/return：退回 { reason, expectedRev? }（仅项目创建者）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => returnVersion(session, vid, request));
}
