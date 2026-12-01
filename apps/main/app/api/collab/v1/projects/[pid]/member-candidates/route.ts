import { collabApi } from "@/lib/collab/route";
import { listCandidates } from "@/lib/collab/members";

type Ctx = { params: Promise<{ pid: string }> };

/** GET /api/collab/v1/projects/:pid/member-candidates：可加入的账号（仅创建者）。 */
export async function GET(_request: Request, { params }: Ctx) {
  const { pid } = await params;
  return collabApi((session) => listCandidates(session, pid));
}
