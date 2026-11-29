import { isCollabEnabled } from "@prd-lab/core";
import { getSession, type Session } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { AuthenticationUnavailableError } from "@/lib/auth/errors";
import { collabErrorResponse } from "./errors";

/**
 * `/api/collab/v1/**` 的统一入口：功能开关关闭时整组 404（设计 D13）；认证复用 getSession()
 * （浏览器 Cookie 或 Bearer prd_）；浏览器写请求的 CSRF 由 proxy.ts 统一校验。
 * 业务错误（CollabError）与 gateway 错误（GatewayRpcError）在这里转成标准错误响应；所有响应不缓存。
 */
export async function collabApi(run: (session: Session) => Promise<Response>): Promise<Response> {
  if (!isCollabEnabled()) return noStore(errorResponse("not_found"));
  let session: Session | null;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return noStore(errorResponse("authentication_unavailable"));
    throw e;
  }
  if (!session) return noStore(errorResponse("unauthorized"));
  return noStore(await handleErrors(() => run(session)));
}

export async function handleErrors(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    return collabErrorResponse(e);
  }
}

export function noStore(res: Response): Response {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
