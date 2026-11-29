import { collabApi } from "@/lib/collab/route";
import { versionDiff } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** GET /api/collab/v1/versions/:vid/diff：与目标线（默认）或起点（?against=base）的文件级差异。 */
export async function GET(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => versionDiff(session, vid, new URL(request.url)));
}
