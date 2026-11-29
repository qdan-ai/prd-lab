import {
  GATEWAY_INTERNAL_PREFIX,
  GATEWAY_SECRET_HEADER,
  type CreateBranchRequest,
  type CreateBranchResponse,
  type DiffResponse,
  type FinalizeRequest,
  type FinalizeResponse,
  type GatewayErrorCode,
  type IndexReport,
  type InitRepoRequest,
  type InitRepoResponse,
  type IsAncestorResponse,
  type LogResponse,
  type RefsResponse,
  type SubmitRequest,
  type SubmitResponse,
  type TreeResponse,
} from "@prd-lab/core";

/**
 * git-gateway 内部 RPC 客户端（契约见 core `collab/gateway-contract.ts`）。
 * 基址 env `COLLAB_GATEWAY_URL`，服务密钥 env `COLLAB_INTERNAL_SECRET`（请求头 x-collab-internal-secret）。
 *
 * 失败一律抛 {@link GatewayRpcError}：
 * - gateway 回了错误体 → code 为其 error_code；
 * - 网络不可达 / 未配置 → code "unavailable"；超时 → code "timeout"（调用方按场景决定是否判失败：
 *   定稿超时不判失败，只回「处理中」，设计 T6c）。
 */
export class GatewayRpcError extends Error {
  constructor(
    readonly code: GatewayErrorCode | "unavailable" | "timeout",
    message: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "GatewayRpcError";
  }
}

const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 60_000;

function base(): string {
  const url = process.env.COLLAB_GATEWAY_URL;
  if (!url) throw new GatewayRpcError("unavailable", "COLLAB_GATEWAY_URL 未配置", 503);
  return url.replace(/\/+$/, "");
}

function repoUrl(pid: string, tail: string, query?: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const qs = q.toString();
  return `${base()}${GATEWAY_INTERNAL_PREFIX}/repos/${encodeURIComponent(pid)}${tail}${qs ? `?${qs}` : ""}`;
}

async function call(url: string, init: { method: "GET" | "POST"; body?: unknown; timeoutMs: number }): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: {
        [GATEWAY_SECRET_HEADER]: process.env.COLLAB_INTERNAL_SECRET ?? "",
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init.timeoutMs),
      cache: "no-store",
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new GatewayRpcError("timeout", "git-gateway 响应超时", 504);
    throw new GatewayRpcError("unavailable", "git-gateway 不可用", 503);
  }
  if (!res.ok) {
    let body: { error_code?: string; message?: string; details?: Record<string, unknown> } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      // 非 JSON 错误体
    }
    throw new GatewayRpcError(
      (body.error_code as GatewayErrorCode | undefined) ?? "internal_error",
      body.message ?? `git-gateway ${res.status}`,
      res.status,
      body.details,
    );
  }
  return res;
}

async function json<T>(url: string, init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number }): Promise<T> {
  const res = await call(url, { ...init, timeoutMs: init.timeoutMs ?? READ_TIMEOUT_MS });
  return (await res.json()) as T;
}

export type BlobResult = { body: ReadableStream<Uint8Array> | null; contentLength: number | null; blobOid: string | null };

export const gateway = {
  refs: (pid: string) => json<RefsResponse>(repoUrl(pid, "/refs"), { method: "GET" }),
  tree: (pid: string, oid: string, path = "") =>
    json<TreeResponse>(repoUrl(pid, "/tree", { oid, path }), { method: "GET" }),
  async blob(pid: string, oid: string, path: string): Promise<BlobResult> {
    const res = await call(repoUrl(pid, "/blob", { oid, path }), { method: "GET", timeoutMs: READ_TIMEOUT_MS });
    const len = res.headers.get("content-length");
    return { body: res.body, contentLength: len !== null ? Number(len) : null, blobOid: res.headers.get("x-collab-blob-oid") };
  },
  log: (pid: string, to: string, exclude: string | null, limit = 200) =>
    json<LogResponse>(repoUrl(pid, "/log", { to, exclude, limit }), { method: "GET" }),
  diff: (pid: string, from: string, to: string) => json<DiffResponse>(repoUrl(pid, "/diff", { from, to }), { method: "GET" }),
  isAncestor: (pid: string, ancestor: string, descendant: string) =>
    json<IsAncestorResponse>(repoUrl(pid, "/is-ancestor", { ancestor, descendant }), { method: "GET" }),
  indexCheck: (pid: string, oid: string) =>
    json<IndexReport>(repoUrl(pid, "/index-check"), { method: "POST", body: { oid } }),
  init: (pid: string, body: InitRepoRequest) =>
    json<InitRepoResponse>(repoUrl(pid, "/init"), { method: "POST", body, timeoutMs: WRITE_TIMEOUT_MS }),
  createBranch: (pid: string, vid: string, body: CreateBranchRequest) =>
    json<CreateBranchResponse>(repoUrl(pid, `/versions/${encodeURIComponent(vid)}/branch`), {
      method: "POST",
      body,
      timeoutMs: WRITE_TIMEOUT_MS,
    }),
  submit: (pid: string, vid: string, body: SubmitRequest) =>
    json<SubmitResponse>(repoUrl(pid, `/versions/${encodeURIComponent(vid)}/submit`), {
      method: "POST",
      body,
      timeoutMs: WRITE_TIMEOUT_MS,
    }),
  finalize: (pid: string, vid: string, body: FinalizeRequest) =>
    json<FinalizeResponse>(repoUrl(pid, `/versions/${encodeURIComponent(vid)}/finalize`), {
      method: "POST",
      body,
      timeoutMs: WRITE_TIMEOUT_MS,
    }),
};

export type GatewayClient = typeof gateway;
