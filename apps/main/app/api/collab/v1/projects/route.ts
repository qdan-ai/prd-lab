import { requestOrigin } from "@/lib/api/request-origin";
import { COLLAB_CONTRACT_VERSION } from "@prd-lab/core";
import { collabApi } from "@/lib/collab/route";
import { createProject, listProjects } from "@/lib/collab/projects";

/** GET /api/collab/v1/projects：当前用户站内可读的协同项目。 */
export async function GET(request: Request) {
  return collabApi(async (session) =>
    Response.json({ contractVersion: COLLAB_CONTRACT_VERSION, projects: await listProjects(session, requestOrigin(request)) }),
  );
}

/** POST /api/collab/v1/projects { name, visibility, requestId }：建协同项目（设计 T6a）。 */
export async function POST(request: Request) {
  return collabApi((session) => createProject(session, request, requestOrigin(request)));
}
