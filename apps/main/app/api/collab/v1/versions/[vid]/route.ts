import { collabApi } from "@/lib/collab/route";
import { patchVersion, versionDetail } from "@/lib/collab/versions";

type Ctx = { params: Promise<{ vid: string }> };

/** GET /api/collab/v1/versions/:vid：版本详情（头部提交、目标线与落后、状态、最近一次定稿尝试）。 */
export async function GET(_request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => versionDetail(session, vid));
}

/** PATCH /api/collab/v1/versions/:vid { name?, goal?, description?, expectedRev }：仅草稿；作者，或项目创建者、管理员。 */
export async function PATCH(request: Request, { params }: Ctx) {
  const { vid } = await params;
  return collabApi((session) => patchVersion(session, vid, request));
}
