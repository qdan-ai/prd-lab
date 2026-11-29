import { canReadCollabOnline, getCollabMembership, getCollabProject, isCollabEnabled } from "@prd-lab/core";
import { getSession } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { requestOrigin } from "@/lib/api/request-origin";
import { AuthenticationUnavailableError } from "@/lib/auth/errors";
import { GatewayRpcError } from "@/lib/collab/gateway-client";
import { parseNext, resignedUrl } from "@/lib/collab/share";
import { listVersionRows, loadGitContext, visibleOids } from "@/lib/collab/service";

/**
 * GET /api/collab/v1/preview-refresh?next=/c/<旧签名>/<pid>/<oid>/<路径>
 *
 * 站内用户的预览签名续期（设计 T7）：预览站 /c 签名过期后的文档导航 302 到这里（origin 取自签名载荷）。
 * 未登录 → 去登录页；复核「当前仍可读该项目」且「该提交仍是当前可见提交」后签新签名，302 回预览站同一路径；
 * 其余一律 404（不区分原因）。重定向目标 origin 只取本站配置，next 只接受 /c 路径。
 */
export async function GET(request: Request) {
  if (!isCollabEnabled()) return text(404, "Not Found");
  const url = new URL(request.url);
  let session;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return errorResponse("authentication_unavailable");
    throw e;
  }
  const origin = requestOrigin(request);
  if (!session) {
    const self = `${origin}${url.pathname}${url.search}`;
    return redirect(`${origin}/login?callbackUrl=${encodeURIComponent(self)}`);
  }
  const parsed = parseNext(url.searchParams.get("next"));
  if (!parsed) return text(404, "预览地址无效");
  const project = await getCollabProject(parsed.pid);
  if (!project || project.repoStatus !== "ready") return text(404, "该项目不存在或无权访问");
  const membership = await getCollabMembership(parsed.pid, session.userId);
  if (!canReadCollabOnline(project, membership)) return text(404, "该项目不存在或无权访问");
  let visible: Set<string>;
  try {
    const [rows, ctx] = await Promise.all([listVersionRows(parsed.pid), loadGitContext(parsed.pid)]);
    visible = visibleOids(rows, ctx, { includeAbandoned: true });
  } catch (e) {
    if (e instanceof GatewayRpcError) return text(503, "协同服务暂时不可用，请稍后刷新");
    throw e;
  }
  if (!visible.has(parsed.oid)) {
    return text(404, "这个提交已不是版本的当前内容，请回到项目页重新打开");
  }
  return redirect(resignedUrl(parsed, { kind: "user", userId: session.userId }, origin));
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "private, no-store" } });
}

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}
