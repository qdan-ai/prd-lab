import { collabApi } from "@/lib/collab/route";
import { versionCommits } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** GET /api/collab/v1/versions/:vid/commits：提交记录（站内可读者；访客不提供）。 */
export async function GET(_request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => versionCommits(session, vid));
}
