import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { GATEWAY_INTERNAL_PREFIX, GATEWAY_SECRET_HEADER, isCollabEnabled, isUuid } from "@prd-lab/core";
import type { GatewayConfig } from "./config";
import type { Ctx, TestHooks } from "./context";
import { GatewayFail } from "./errors";
import { finalizeVersion, recoverAll, recoverProject, submitVersion } from "./finalize";
import { Git } from "./git";
import { GitHttp, json, readBody, safeEqual } from "./http-git";
import { ProjectLocks } from "./lock";
import {
  createBranch,
  gcRepo,
  indexCheck,
  initRepo,
  readBlob,
  readDiff,
  readIsAncestor,
  readLog,
  readRefs,
  readTree,
} from "./repo-ops";

/**
 * git-gateway 服务（设计 T1）：
 *   /git/<pid>.git/…                 Git Smart HTTP（nginx 转发，对外）
 *   /internal/v1/repos/:pid/…         内部 RPC（仅容器网络，x-collab-internal-secret）
 *   /internal/hook/pre-receive        本进程派生的 pre-receive 钩子回调（进程随机密钥）
 *   /healthz                          存活检查
 * 功能开关 COLLAB_ENABLED 关闭时 /git/ 与内部 RPC 一律 404（设计 D13）；恢复流程不受开关影响。
 */

export type Gateway = {
  ctx: Ctx;
  server: http.Server;
  port: number;
  close: () => Promise<void>;
};

const READ_BODY_LIMIT = 1024 * 1024;

type Route = {
  method: "GET" | "POST";
  re: RegExp;
  run: (ctx: Ctx, m: RegExpExecArray, url: URL, body: Record<string, unknown>) => Promise<unknown>;
  raw?: boolean;
};

const ROUTES: Route[] = [
  { method: "GET", re: /^\/repos\/([^/]+)\/refs$/, run: (c, m) => readRefs(c, m[1]!) },
  { method: "GET", re: /^\/repos\/([^/]+)\/tree$/, run: (c, m, u) => readTree(c, m[1]!, u.searchParams) },
  { method: "GET", re: /^\/repos\/([^/]+)\/blob$/, run: (c, m, u) => readBlob(c, m[1]!, u.searchParams), raw: true },
  { method: "GET", re: /^\/repos\/([^/]+)\/log$/, run: (c, m, u) => readLog(c, m[1]!, u.searchParams) },
  { method: "GET", re: /^\/repos\/([^/]+)\/diff$/, run: (c, m, u) => readDiff(c, m[1]!, u.searchParams) },
  { method: "GET", re: /^\/repos\/([^/]+)\/is-ancestor$/, run: (c, m, u) => readIsAncestor(c, m[1]!, u.searchParams) },
  { method: "POST", re: /^\/repos\/([^/]+)\/index-check$/, run: (c, m, _u, b) => indexCheck(c, m[1]!, b) },
  { method: "POST", re: /^\/repos\/([^/]+)\/init$/, run: (c, m, _u, b) => initRepo(c, m[1]!, b) },
  { method: "POST", re: /^\/repos\/([^/]+)\/versions\/([^/]+)\/branch$/, run: (c, m, _u, b) => createBranch(c, m[1]!, m[2]!, b) },
  { method: "POST", re: /^\/repos\/([^/]+)\/versions\/([^/]+)\/submit$/, run: (c, m, _u, b) => submitVersion(c, m[1]!, m[2]!, b) },
  { method: "POST", re: /^\/repos\/([^/]+)\/versions\/([^/]+)\/finalize$/, run: (c, m, _u, b) => finalizeVersion(c, m[1]!, m[2]!, b) },
  { method: "POST", re: /^\/repos\/([^/]+)\/recover$/, run: (c, m) => recoverProject(c, m[1]!) },
  { method: "POST", re: /^\/repos\/([^/]+)\/gc$/, run: (c, m) => gcRepo(c, m[1]!) },
];

async function handleInternal(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const secret = req.headers[GATEWAY_SECRET_HEADER];
  if (typeof secret !== "string" || !safeEqual(secret, ctx.config.internalSecret)) {
    json(res, 401, new GatewayFail("unauthorized", "内部密钥无效").toBody());
    return;
  }
  const sub = url.pathname.slice(GATEWAY_INTERNAL_PREFIX.length);
  for (const r of ROUTES) {
    const m = r.re.exec(sub);
    if (!m) continue;
    if (req.method !== r.method) break;
    if (!isUuid(m[1]!) || (m[2] !== undefined && !isUuid(m[2]))) throw new GatewayFail("not_found", "资源不存在");
    let body: Record<string, unknown> = {};
    if (r.method === "POST") {
      const raw = (await readBody(req, READ_BODY_LIMIT)).toString("utf8");
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
      } catch {
        throw new GatewayFail("validation_error", "请求体不是 JSON 对象");
      }
    }
    const out = await r.run(ctx, m, url, body);
    if (r.raw) {
      const { data, blobOid } = out as { data: Buffer; blobOid: string };
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": data.length, "x-collab-blob-oid": blobOid });
      res.end(data);
    } else {
      json(res, 200, out);
    }
    return;
  }
  throw new GatewayFail("not_found", "接口不存在");
}

async function repoProjectIds(gitDataDir: string): Promise<string[]> {
  const names = await readdir(gitDataDir).catch(() => [] as string[]);
  return names.flatMap((n) => {
    const m = /^(.+)\.git$/.exec(n);
    return m && isUuid(m[1]!) ? [m[1]!] : [];
  });
}

/** 原始路径含反斜杠（含 %5c），或有 `..` 段（含 %2e 编码，大小写不敏感）→ 直接 400。 */
export function isSuspiciousPath(raw: string): boolean {
  if (raw.includes("\\") || /%5c/i.test(raw)) return true;
  return raw.split("/").some((seg) => seg.replace(/%2e/gi, ".") === "..");
}

export async function createGateway(config: GatewayConfig, hooks: TestHooks = {}): Promise<Gateway> {
  await mkdir(config.gitDataDir, { recursive: true });
  const home = path.join(config.gitDataDir, ".gateway-home");
  await mkdir(home, { recursive: true });
  const ctx: Ctx = {
    config,
    git: new Git(home),
    locks: new ProjectLocks(),
    hooks,
    hookSecret: randomBytes(24).toString("hex"),
    hookUrl: "",
  };
  const gitHttp = new GitHttp(ctx);

  // 启动恢复：此时还没有任何在途子进程，先清所有仓库的残留锁，再恢复全部 executing（设计 T6c）
  try {
    const r = await recoverAll(ctx, { projectIds: await repoProjectIds(config.gitDataDir) });
    if (r.checked) console.log(`[git-gateway] startup recovery: ${JSON.stringify(r)}`);
  } catch (e) {
    console.error("[git-gateway] startup recovery failed (will retry periodically):", e);
  }

  const server = http.createServer((req, res) => {
    // 分流只看原始路径：WHATWG URL 会把 `\` 当 `/` 并解析 `..`（含 %2e%2e），`/git/..\internal/...` 会被解析成内部路由
    const raw = (req.url ?? "/").split("?")[0]!;
    const url = new URL(req.url ?? "/", "http://gateway.local");
    void (async () => {
      try {
        if (isSuspiciousPath(raw)) return json(res, 400, new GatewayFail("validation_error", "路径不合法").toBody());
        if (raw.startsWith("/git/")) {
          if (!isCollabEnabled() || !(await gitHttp.handle(req, res, url))) json(res, 404, new GatewayFail("not_found", "not found").toBody());
          return;
        }
        if (raw === "/healthz") return json(res, 200, { ok: true });
        if (raw === "/internal/hook/pre-receive" && req.method === "POST") return await gitHttp.handleHook(req, res);
        if (!isCollabEnabled()) return json(res, 404, new GatewayFail("not_found", "not found").toBody());
        if (raw.startsWith(`${GATEWAY_INTERNAL_PREFIX}/`)) return await handleInternal(ctx, req, res, url);
        json(res, 404, new GatewayFail("not_found", "not found").toBody());
      } catch (e) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (e instanceof GatewayFail) return json(res, e.status, e.toBody());
        console.error("[git-gateway] unhandled error:", e);
        json(res, 500, new GatewayFail("internal_error", "内部错误").toBody());
      }
    })();
  });
  server.requestTimeout = config.requestTimeoutMs;
  server.headersTimeout = Math.min(60_000, config.requestTimeoutMs || 60_000);

  await new Promise<void>((resolve) => server.listen(config.port, config.host, resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : config.port;
  ctx.hookUrl = `http://127.0.0.1:${port}/internal/hook/pre-receive`;

  let timer: NodeJS.Timeout | null = null;
  if (config.recoverIntervalMs > 0) {
    timer = setInterval(() => {
      recoverAll(ctx).catch((e) => console.error("[git-gateway] periodic recovery failed:", e));
    }, config.recoverIntervalMs);
    timer.unref();
  }

  return {
    ctx,
    server,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        if (timer) clearInterval(timer);
        gitHttp.closeAll();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
