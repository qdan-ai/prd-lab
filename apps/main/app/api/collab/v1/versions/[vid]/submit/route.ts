import { collabApi } from "@/lib/collab/route";
import { submitVersion } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** POST /api/collab/v1/versions/:vid/submit：申请定稿 { description, expectedRev, opId }（作者；创建者自己的版本直接定稿）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => submitVersion(session, vid, request));
}
