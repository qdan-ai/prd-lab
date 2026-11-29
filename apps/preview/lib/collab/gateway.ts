import { GATEWAY_INTERNAL_PREFIX, GATEWAY_SECRET_HEADER, type TreeResponse } from "@prd-lab/core";

/**
 * 预览站读 git-gateway 的只读客户端（契约见 core `collab/gateway-contract.ts`；写法参照主站
 * `apps/main/lib/collab/gateway-client.ts`）。只用 tree / blob 两个读接口；预览站不挂 Git 数据卷（设计 T1）。
 *
 * 基址 env `COLLAB_GATEWAY_URL`，服务密钥 env `COLLAB_INTERNAL_SECRET`。
 * 失败一律抛 {@link PreviewGatewayError}：gateway 回了错误体 → code 为其 error_code、status 为其 HTTP 状态；
 * 未配置 / 不可达 → "unavailable"（503）；超时 → "timeout"（504）。
 */
export class PreviewGatewayError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "PreviewGatewayError";
  }
}

const READ_TIMEOUT_MS = 30_000;

function repoUrl(pid: string, tail: string, query: Record<string, string>): string {
  const base = process.env.COLLAB_GATEWAY_URL;
  if (!base) throw new PreviewGatewayError("unavailable", "COLLAB_GATEWAY_URL 未配置", 503);
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== "") q.set(k, v);
  const qs = q.toString();
  return `${base.replace(/\/+$/, "")}${GATEWAY_INTERNAL_PREFIX}/repos/${encodeURIComponent(pid)}${tail}${qs ? `?${qs}` : ""}`;
}

async function call(url: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: { [GATEWAY_SECRET_HEADER]: process.env.COLLAB_INTERNAL_SECRET ?? "" },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new PreviewGatewayError("timeout", "git-gateway 响应超时", 504);
    throw new PreviewGatewayError("unavailable", "git-gateway 不可用", 503);
  }
  if (!res.ok) {
    let body: { error_code?: string; message?: string } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      // 非 JSON 错误体
    }
    throw new PreviewGatewayError(body.error_code ?? "internal_error", body.message ?? `git-gateway ${res.status}`, res.status);
  }
  return res;
}

export const previewGateway = {
  async tree(pid: string, oid: string, path = ""): Promise<TreeResponse> {
    const res = await call(repoUrl(pid, "/tree", { oid, path }));
    return (await res.json()) as TreeResponse;
  },
  async blob(pid: string, oid: string, path: string): Promise<Buffer> {
    const res = await call(repoUrl(pid, "/blob", { oid, path }));
    return Buffer.from(await res.arrayBuffer());
  },
};

export type PreviewGateway = typeof previewGateway;
