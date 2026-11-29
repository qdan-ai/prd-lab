import { collabApi } from "@/lib/collab/route";
import { resumeVersion } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** POST /api/collab/v1/versions/:vid/resume：恢复为草稿 { expectedRev? }（作者或项目创建者）。 */
export async function POST(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => resumeVersion(session, vid, request));
}
