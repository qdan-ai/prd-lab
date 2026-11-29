import { collabApi } from "@/lib/collab/route";
import { createVersion, listVersions } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ pid: string }> };

/** GET /api/collab/v1/projects/:pid/versions[?includeAbandoned=1]：版本卡片（主从、倒序）。 */
export async function GET(request: Request, { params }: Ctx) {
  const { pid } = await params;
  return collabApi((session) => listVersions(session, pid, new URL(request.url)));
}

/** POST /api/collab/v1/projects/:pid/versions：新建版本或修订（成员）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { pid } = await params;
  return collabApi((session) => createVersion(session, pid, request));
}
