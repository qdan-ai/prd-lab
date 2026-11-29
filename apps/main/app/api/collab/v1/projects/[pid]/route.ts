import { requestOrigin } from "@/lib/api/request-origin";
import { COLLAB_CONTRACT_VERSION } from "@prd-lab/core";
import { collabApi } from "@/lib/collab/route";
import { projectView } from "@/lib/collab/projects";
import { loadReadableProject } from "@/lib/collab/service";

type Ctx = { params: Promise<{ pid: string }> };

/** GET /api/collab/v1/projects/:pid：正式内容摘要、我的角色、仓库状态、系统方案 ID。 */
export async function GET(request: Request, { params }: Ctx) {
  const { pid } = await params;
  return collabApi(async (session) => {
    const access = await loadReadableProject(pid, session.userId);
    return Response.json({ contractVersion: COLLAB_CONTRACT_VERSION, project: await projectView(access, requestOrigin(request)) });
  });
}
