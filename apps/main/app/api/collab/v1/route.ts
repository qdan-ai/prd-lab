import {
  COLLAB_API_PREFIX,
  COLLAB_CONTRACT_VERSION,
  COLLAB_FIELD_LIMITS,
  COLLAB_PUSH_LIMIT_DEFAULTS,
  GIT_HTTP_PREFIX,
  isCollabEnabled,
  type CollabMetaResponse,
} from "@prd-lab/core";
import { errorResponse } from "@/lib/api/errors";
import { requestOrigin } from "@/lib/api/request-origin";

/** 与 git-gateway 同名 env；三个容器共用同一份 .env，取值一致。 */
function positiveInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * GET /api/collab/v1：能力探测（不需要登录）。工具在授权前先调一次：
 * 404 = 服务端没开协同功能；200 给出契约版本、Git 与授权地址、字段与推送上限。
 */
export async function GET(request: Request) {
  if (!isCollabEnabled()) {
    const res = errorResponse("not_found");
    res.headers.set("Cache-Control", "no-store");
    return res;
  }
  const origin = requestOrigin(request);
  const body: CollabMetaResponse = {
    contractVersion: COLLAB_CONTRACT_VERSION,
    apiPrefix: COLLAB_API_PREFIX,
    gitUrlPrefix: `${origin}${GIT_HTTP_PREFIX}`,
    authorizeUrl: `${origin}/cli/auth`,
    limits: {
      ...COLLAB_FIELD_LIMITS,
      maxPushBytes: positiveInt("COLLAB_GW_MAX_PUSH_BYTES", COLLAB_PUSH_LIMIT_DEFAULTS.maxPushBytes),
      pushTimeoutSeconds: Math.round(positiveInt("COLLAB_GW_REQUEST_TIMEOUT_MS", COLLAB_PUSH_LIMIT_DEFAULTS.requestTimeoutMs) / 1000),
    },
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
