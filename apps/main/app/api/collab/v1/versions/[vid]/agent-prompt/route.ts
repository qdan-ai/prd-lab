import { requestOrigin } from "@/lib/api/request-origin";
import { collabApi } from "@/lib/collab/route";
import { versionAgentPrompt } from "@/lib/collab/content";

type Ctx = { params: Promise<{ vid: string }> };

/** GET /api/collab/v1/versions/:vid/agent-prompt：复制给 Agent 的上下文（非成员不含 Git 地址）。 */
export async function GET(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => versionAgentPrompt(session, vid, requestOrigin(request)));
}
