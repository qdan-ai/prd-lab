import { errorCodes, errorResponse, type ErrorCode } from "@/lib/api/errors";
import { GatewayRpcError } from "./gateway-client";
import { CollabError } from "./service";

/**
 * 业务错误（CollabError）与 gateway 错误（GatewayRpcError）→ 标准错误响应 `{ error_code, message, details? }`；
 * 其他异常原样抛出。不依赖登录模块，访客路径（/share/...）也可直接用。
 */
export function collabErrorResponse(e: unknown): Response {
  if (e instanceof CollabError) return errorResponse(e.code, e.message, e.details);
  if (e instanceof GatewayRpcError) return gatewayErrorResponse(e);
  throw e;
}

/** gateway 业务错误码与主站同名的原样转出；鉴权失败 / 内部错误 / 不可达统一 503 gateway_unavailable。 */
export function gatewayErrorResponse(e: GatewayRpcError): Response {
  if (e.code === "not_found") return errorResponse("not_found", e.message);
  if (e.code !== "unauthorized" && e.code !== "internal_error" && e.code in errorCodes) {
    return errorResponse(e.code as ErrorCode, e.message, e.details);
  }
  return errorResponse("gateway_unavailable", "协同服务暂时不可用，请稍后重试", { cause: e.code });
}
