import { collabApi } from "@/lib/collab/route";
import { removeMember, updateMemberRole } from "@/lib/collab/members";

type Ctx = { params: Promise<{ pid: string; uid: string }> };

/** PATCH /api/collab/v1/projects/:pid/members/:uid { role }：改角色（仅 lead；lead 自己不可改）。 */
export async function PATCH(request: Request, { params }: Ctx) {
  const { pid, uid } = await params;
  return collabApi((session) => updateMemberRole(session, pid, uid, request));
}

/** DELETE /api/collab/v1/projects/:pid/members/:uid：移除成员（仅 lead；lead 不可移除）。 */
export async function DELETE(_request: Request, { params }: Ctx) {
  const { pid, uid } = await params;
  return collabApi((session) => removeMember(session, pid, uid));
}
