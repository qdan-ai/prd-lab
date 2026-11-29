import { requestOrigin } from "@/lib/api/request-origin";
import { collabApi } from "@/lib/collab/route";
import { retryInit } from "@/lib/collab/projects";

type Ctx = { params: Promise<{ pid: string }> };

/** POST /api/collab/v1/projects/:pid/init：初始化失败后由创建者重试（gateway 建库幂等）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { pid } = await params;
  return collabApi((session) => retryInit(session, pid, requestOrigin(request)));
}
