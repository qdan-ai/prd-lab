import { collabApi } from "@/lib/collab/route";
import { versionIndexCheck } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** GET /api/collab/v1/versions/:vid/index-check：申请前预检 AGENTS.md 项目索引（按该版本当前可见提交）。 */
export async function GET(_request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => versionIndexCheck(session, vid));
}
