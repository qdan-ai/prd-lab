import { collabApi } from "@/lib/collab/route";
import { versionRaw } from "@/lib/collab/content";

type Ctx = { params: Promise<{ vid: string }> };

/** GET /api/collab/v1/versions/:vid/raw：按版本读文件原文 ?path=（主站域名下不可执行）。 */
export async function GET(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => versionRaw(session, vid, new URL(request.url)));
}
