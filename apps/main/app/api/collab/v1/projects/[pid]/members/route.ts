import { collabApi } from "@/lib/collab/route";
import { addMember, listMembers } from "@/lib/collab/members";

type Ctx = { params: Promise<{ pid: string }> };

/** GET /api/collab/v1/projects/:pid/members：当前成员（成员可看）。 */
export async function GET(_request: Request, { params }: Ctx) {
  const { pid } = await params;
  return collabApi((session) => listMembers(session, pid));
}

/** POST /api/collab/v1/projects/:pid/members { name | userId, role }：加入成员（仅 lead）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { pid } = await params;
  return collabApi((session) => addMember(session, pid, request));
}
