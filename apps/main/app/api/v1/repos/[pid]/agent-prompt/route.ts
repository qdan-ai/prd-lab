import { AuthenticationUnavailableError } from "@/lib/auth/errors";
import { getShareWithPassword } from "@prd-lab/core";
import { buildRepoAgentPrompt } from "@prd-lab/core/repo";
import { getSession } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { requestOrigin } from "@/lib/api/request-origin";
import { canReadSharePassword, requireRepoAgentPromptAccess } from "@/lib/repo/route-helpers";

type Ctx = { params: Promise<{ pid: string }> };

/**
 * GET /api/v1/repos/:pid/agent-prompt?k=<版本 key>
 * 「复制给 AI」的提示词（G-canvas 取用）：不带密码的一段 + 带 {{PASSWORD}} 占位的一段，
 * 另给访客链接号、有无密码、密码版本号（本机记下的密码据此判断是否过期）。模板里不含明文密码。
 * `password`：可取回的访问密码明文，只给创建者与已开启团队协作项目里未移除的成员（`canReadSharePassword`），
 * 且只在与模板出自同一条链接、同一个密码版本时给；其余为 null。
 * `k` 缺省 = 不锁版本。权限见 `requireRepoAgentPromptAccess`；没有访客链接 → 404 share_not_found。
 */
export async function GET(request: Request, { params }: Ctx) {
  let session;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return errorResponse("authentication_unavailable");
    throw e;
  }
  if (!session) return errorResponse("unauthorized");
  const { pid } = await params;
  const repo = await requireRepoAgentPromptAccess(pid, session);
  if (repo instanceof Response) return repo;

  const result = await buildRepoAgentPrompt(repo, requestOrigin(request), new URL(request.url).searchParams.get("k"));
  switch (result.status) {
    case "no_share":
      return errorResponse("share_not_found", "项目还没有访客链接");
    case "version_not_found":
      return errorResponse("not_found", "没有这个版本");
    case "version_withdrawn":
      return errorResponse("version_withdrawn", "这个版本已被撤回", { replacement: result.replacement });
    case "ok": {
      const { status: _status, ...body } = result;
      return Response.json({ ...body, password: await passwordFor(repo, session, body) }, { headers: { "Cache-Control": "private, no-store" } });
    }
  }
}

async function passwordFor(
  repo: Parameters<typeof canReadSharePassword>[0] & { versionId: string },
  session: Parameters<typeof canReadSharePassword>[1],
  prompt: { shareId: string; hasPassword: boolean; passwordVersion: number },
): Promise<string | null> {
  if (!prompt.hasPassword || !(await canReadSharePassword(repo, session))) return null;
  const share = await getShareWithPassword(repo.versionId);
  if (!share || share.shareId !== prompt.shareId || share.passwordVersion !== prompt.passwordVersion) return null;
  return share.password;
}
