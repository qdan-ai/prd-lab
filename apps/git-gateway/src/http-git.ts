import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Transform } from "node:stream";
import { canUseCollabGit, getCollabMembership, getCollabProject, isUuid } from "@prd-lab/core";
import { type Ctx } from "./context";
import { cleanupStaleLocks } from "./repo-ops";
import { LockTimeoutError } from "./lock";
import { checkPush, type RefUpdate } from "./push-check";
import { authenticateToken } from "./store";

/**
 * Git Smart HTTP 接入（设计 T4）：认证 prd_ 令牌 → 项目门禁 → 转交 git http-backend。
 *
 * 放行路径只有：GET info/refs?service=git-upload-pack|git-receive-pack、POST git-upload-pack、POST git-receive-pack；
 * 其他（哑协议、objects/*、HEAD 等）一律 404。http-backend 的环境变量从零构造，不把请求头、URL 拼进命令行。
 *
 * 反向代理半双工约束：git http-backend 的 service_rpc 在读完 stdin 之前就会先输出 200 CGI 响应头；
 * 若在请求体发完（req end）前就回传响应头给 Nginx，Nginx（ngx_http_upstream_send_response）会停止继续发送剩余请求体，
 * 导致大包推送永久卡死直至超时。因此响应头与早期 stdout 数据必须暂存到请求体收完（或 cgi 提前退出）后再刷出。
 *
 * 推送：pre-receive 钩子回调 /internal/hook/pre-receive 时取项目锁（对象已收完并建好索引），
 * 锁一直持有到该 http-backend 进程退出，保证推送检查与写引用之间不会插入状态变化。
 */

/** 请求体尚未收完前，cgi.stdout 的内存暂存上限（正常 git http-backend 此时仅输出 ~160B 响应头）。 */
const PRE_BODY_STDOUT_HIGH_WATER = 4 * 1024 * 1024;
/** 中止子进程组时 SIGTERM → SIGKILL 的宽限期，让 git receive-pack 有机会清理 objects/incoming-*。 */
const KILL_GRACE_MS = 2_000;

type PushSession = {
  projectId: string;
  userId: string;
  closed: boolean;
  release: (() => void) | null;
  /** 取得项目锁后才登记为在途写引用进程（之前 receive-pack 不可能持有引用锁） */
  untrack: (() => void) | null;
};

type ActiveChild = {
  locked: () => boolean;
  terminate: (reason: string) => void;
};

export class GitHttp {
  private sessions = new Map<string, PushSession>();
  private active = new Set<ActiveChild>();

  constructor(private readonly ctx: Ctx) {}

  /** 停服时终止尚未持锁的在途 Git 子进程组（持锁的写入让其自然完成，避免半截引用锁）。 */
  closeAll(): void {
    for (const entry of [...this.active]) {
      if (!entry.locked()) entry.terminate("server_close");
    }
  }

  /** 返回 true 表示已处理（路径属于 /git/）。 */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (!url.pathname.startsWith("/git/")) return false;
    const m = /^\/git\/([0-9a-f-]{36})\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(url.pathname);
    const service = url.searchParams.get("service");
    const allowed =
      m &&
      isUuid(m[1]!) &&
      ((req.method === "GET" && m[2] === "info/refs" && (service === "git-upload-pack" || service === "git-receive-pack")) ||
        (req.method === "POST" && (m[2] === "git-upload-pack" || m[2] === "git-receive-pack")));
    if (!allowed) {
      text(res, 404, "not found\n");
      return true;
    }
    const projectId = m![1]!;
    const op = m![2] === "info/refs" ? `info/refs?${service}` : m![2]!;

    // 1. 认证：只接受 Basic（密码位为 prd_ 令牌）或 Bearer prd_…
    const token = extractToken(req.headers.authorization);
    const user = token ? await authenticateToken(token).catch(() => null) : null;
    if (!user) {
      res.writeHead(401, { "www-authenticate": 'Basic realm="PRD-Lab", charset="UTF-8"', "content-type": "text/plain; charset=utf-8" });
      res.end("需要有效的 PRD-Lab 令牌（用户名任意，密码填 prd_ 令牌）\n");
      return true;
    }

    // 2. 项目门禁：kind=collab、未归档、仓库 ready，且当前有效成员；从未是成员 404，已移除 403
    const project = await getCollabProject(projectId);
    if (!project || project.archivedAt) {
      text(res, 404, "not found\n");
      return true;
    }
    const membership = await getCollabMembership(projectId, user.userId);
    if (membership.status === "none") {
      text(res, 404, "not found\n");
      return true;
    }
    if (membership.status === "removed") {
      text(res, 403, "你已不是本项目成员\n");
      return true;
    }
    if (!canUseCollabGit(project, membership)) {
      text(res, 409, "项目仓库尚未就绪或已暂停写入\n");
      return true;
    }
    if (req.destroyed || res.destroyed) return true;

    // 3. 已知 Content-Length 超限时直接 413，不再派生 git 进程
    const contentLength = parseContentLength(req.headers["content-length"]);
    if (contentLength !== null && contentLength > this.ctx.config.maxPushBytes) {
      console.warn(
        `[git-gateway] git ${req.method} ${op} project=${projectId} user=${user.userId} status=413 contentLength=${contentLength} max=${this.ctx.config.maxPushBytes}`,
      );
      text(res, 413, "推送内容超过上限\n", true);
      return true;
    }

    this.forward(req, res, url, projectId, user.userId, op, m![2] === "git-receive-pack", contentLength);
    return true;
  }

  private forward(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    projectId: string,
    userId: string,
    op: string,
    isReceive: boolean,
    contentLength: number | null,
  ): void {
    const startedAt = Date.now();
    const { config } = this.ctx;
    const env: NodeJS.ProcessEnv = this.ctx.git.env({
      GIT_PROJECT_ROOT: config.gitDataDir,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: url.pathname.slice("/git".length),
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: req.method ?? "GET",
      CONTENT_TYPE: req.headers["content-type"] ?? "",
      REMOTE_USER: userId,
      REMOTE_ADDR: "127.0.0.1",
      // 钩子目录以本进程配置为准（仓库 config 里也写了同值，这里防止部署路径变化后失效）
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: config.hooksDir,
    });
    if (contentLength !== null) env.CONTENT_LENGTH = String(contentLength);
    const enc = req.headers["content-encoding"];
    if (typeof enc === "string" && enc) env.HTTP_CONTENT_ENCODING = enc;
    const proto = req.headers["git-protocol"];
    if (typeof proto === "string" && proto) env.GIT_PROTOCOL = proto;

    let sessionClosed = false;
    let onClose: (() => void) | null = null;
    let session: PushSession | null = null;
    if (isReceive) {
      const pushId = randomBytes(16).toString("hex");
      const s: PushSession = { projectId, userId, closed: false, release: null, untrack: null };
      this.sessions.set(pushId, s);
      Object.assign(env, {
        PRDLAB_PUSH_ID: pushId,
        PRDLAB_HOOK_URL: this.ctx.hookUrl,
        PRDLAB_HOOK_SECRET: this.ctx.hookSecret,
        PRDLAB_HOOK_TIMEOUT_MS: String(config.lockTimeoutMs + 30_000),
      });
      session = s;
      onClose = () => {
        if (sessionClosed) return;
        sessionClosed = true;
        s.closed = true;
        this.sessions.delete(pushId);
        s.untrack?.();
        s.untrack = null;
        const release = s.release;
        s.release = null;
        if (!release) return;
        // 推送已取得项目锁后结束（正常、出错或进程被杀）：释放锁之前清理该仓库残留的引用锁文件。
        // 锁内不会有其他写引用进程，本推送也已退出登记，所以删除是安全的。
        void cleanupStaleLocks(this.ctx, projectId)
          .catch((e) => console.error(`[git-gateway] stale lock cleanup after push failed for ${projectId}:`, e))
          .finally(release);
      };
    }

    // detached: true 让 git / git-http-backend / git-receive-pack 落在独立进程组，中止时能整组清理，不遗留孤儿僵尸进程。
    const cgi = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    let received = 0;
    let respBytes = 0;
    let aborted = false;
    let abortReason: string | null = null;
    let finalStatus = 500;
    let terminated = false;
    let killTimer: NodeJS.Timeout | null = null;

    const killGroup = (sig: NodeJS.Signals) => {
      if (cgi.pid) {
        try {
          process.kill(-cgi.pid, sig);
          return;
        } catch {
          // 进程组已退出或平台不支持负 PID 时退回单进程信号
        }
      }
      try {
        cgi.kill(sig);
      } catch {
        // 已退出
      }
    };

    const terminateCgi = (reason: string) => {
      if (terminated) return;
      terminated = true;
      if (!abortReason) abortReason = reason;
      cgi.stdin.destroy();
      killGroup("SIGTERM");
      killTimer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
      killTimer.unref();
    };

    const activeEntry: ActiveChild = {
      locked: () => Boolean(session?.release),
      terminate: (reason) => terminateCgi(reason),
    };
    this.active.add(activeEntry);

    let reqEnded = req.readableEnded;
    let head = Buffer.alloc(0);
    let parsed: { status: number; headers: Record<string, string> } | null = null;
    const pendingChunks: Buffer[] = [];
    let pendingBytes = 0;
    let headersSent = false;
    let waitingDrain = false;
    let cgiClosed = false;

    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        if (aborted) {
          cb();
          return;
        }
        received += chunk.length;
        if (received > config.maxPushBytes) {
          abort(413, "推送内容超过上限\n", "payload_too_large");
          cb();
          return;
        }
        cb(null, chunk);
      },
    });

    const abort = (status: number, msg: string, reason = `abort_${status}`) => {
      if (aborted) return;
      aborted = true;
      abortReason = reason;
      finalStatus = status;
      req.unpipe(limiter);
      limiter.unpipe(cgi.stdin);
      terminateCgi(reason);
      if (!res.headersSent && !res.destroyed) {
        if (status === 499) res.destroy();
        else text(res, status, msg, true);
      } else if (!res.destroyed) {
        res.destroy();
      }
    };

    const finishIfReady = () => {
      if (!cgiClosed || aborted || res.destroyed || waitingDrain || pendingChunks.length > 0) return;
      if (!headersSent) {
        finalStatus = 500;
        text(res, 500, "internal error\n", !reqEnded);
      } else {
        res.end();
      }
    };

    const writeBodyChunk = (chunk: Buffer): boolean => {
      if (chunk.length === 0 || aborted || res.destroyed) return true;
      respBytes += chunk.length;
      if (!res.write(chunk)) {
        waitingDrain = true;
        cgi.stdout.pause();
        res.once("drain", () => {
          waitingDrain = false;
          if (aborted || res.destroyed) return;
          flushPending();
          if (!waitingDrain) {
            if (cgiClosed) finishIfReady();
            else cgi.stdout.resume();
          }
        });
        return false;
      }
      return true;
    };

    const flushPending = () => {
      while (pendingChunks.length > 0 && !aborted && !res.destroyed && !waitingDrain) {
        const buf = pendingChunks.shift()!;
        pendingBytes -= buf.length;
        if (!writeBodyChunk(buf)) return;
      }
    };

    const flushResponse = () => {
      if (aborted || res.destroyed || !parsed) return;
      // 必须等请求体收完（reqEnded）才发送响应头，避免 Nginx 半双工提前停发剩余请求体；
      // 仅当 cgi 在请求体收完前就退出（cgiClosed）时才立即以 Connection: close 返回错误响应。
      if (!reqEnded && !cgiClosed) return;
      if (!headersSent) {
        const headers = { ...parsed.headers };
        if (!reqEnded) headers.connection = "close";
        finalStatus = parsed.status;
        res.writeHead(parsed.status, headers);
        headersSent = true;
      }
      flushPending();
      if (!waitingDrain) {
        if (cgiClosed) finishIfReady();
        else cgi.stdout.resume();
      }
    };

    req.on("end", () => {
      reqEnded = true;
      flushResponse();
    });
    req.on("error", () => {
      if (!aborted && !reqEnded && !session?.release) abort(400, "请求中断\n", "req_error");
    });
    req.on("close", () => {
      if (!aborted && !reqEnded && !session?.release) abort(499, "", "req_aborted");
    });
    limiter.on("error", () => {});
    cgi.stdin.on("error", () => {});
    if (reqEnded) cgi.stdin.end();
    else req.pipe(limiter).pipe(cgi.stdin);

    res.on("close", () => {
      // 客户端断开：钩子放行（已持项目锁）后不杀进程，让 receive-pack 自然结束，避免写引用中途被杀留下锁；
      // 之前的阶段终止整个进程组（receive-pack 读到 EOF / SIGTERM 退出，或其钩子回调因会话已关闭被拒）。
      if (!cgiClosed && !res.writableFinished && !session?.release) abort(499, "", "client_closed");
    });

    cgi.stdout.on("data", (chunk: Buffer) => {
      if (aborted || res.destroyed) return;
      if (parsed) {
        if (headersSent && !waitingDrain && pendingChunks.length === 0) {
          writeBodyChunk(chunk);
        } else {
          pendingChunks.push(chunk);
          pendingBytes += chunk.length;
          if (!headersSent && pendingBytes >= PRE_BODY_STDOUT_HIGH_WATER) cgi.stdout.pause();
        }
        return;
      }
      head = Buffer.concat([head, chunk]);
      let idx = head.indexOf("\r\n\r\n");
      let sep = 4;
      if (idx < 0) {
        idx = head.indexOf("\n\n");
        sep = 2;
      }
      if (idx < 0) return;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, idx).toString("utf8").split(/\r?\n/)) {
        const i = line.indexOf(":");
        if (i <= 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === "status") status = parseInt(v, 10) || 500;
        else headers[k] = v;
      }
      parsed = { status, headers };
      finalStatus = status;
      const rest = head.subarray(idx + sep);
      head = Buffer.alloc(0);
      if (rest.length > 0) {
        pendingChunks.push(rest);
        pendingBytes += rest.length;
      }
      flushResponse();
    });
    cgi.stderr.on("data", (d: Buffer) => process.stderr.write(`[http-backend ${projectId}] ${d}`));
    cgi.on("error", (e) => {
      console.error("[git-gateway] http-backend spawn failed:", e);
      this.active.delete(activeEntry);
      if (killTimer) clearTimeout(killTimer);
      onClose?.();
      abort(500, "internal error\n", "spawn_error");
    });
    cgi.on("close", (code, signal) => {
      cgiClosed = true;
      this.active.delete(activeEntry);
      if (killTimer) clearTimeout(killTimer);
      onClose?.();
      if (!aborted) {
        if (parsed) flushResponse();
        finishIfReady();
      }
      const ms = Date.now() - startedAt;
      const level = aborted || (code !== 0 && code !== null) || finalStatus >= 400 ? console.warn : console.log;
      level(
        `[git-gateway] git ${req.method} ${op} project=${projectId} user=${userId} status=${finalStatus} reqBytes=${received} respBytes=${respBytes} code=${code ?? "-"} sig=${signal ?? "-"} ms=${ms}${abortReason ? ` abort=${abortReason}` : ""}`,
      );
    });
  }

  /**
   * pre-receive 回调：{ pushId, updates } → { ok, reason }。在这里取项目锁（超时整批拒绝 repo_busy），
   * 锁交给推送会话，http-backend 退出时释放；数据库不可用时整批拒绝。
   */
  async handleHook(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedAt = Date.now();
    const secret = req.headers["x-prdlab-hook-secret"];
    if (typeof secret !== "string" || !safeEqual(secret, this.ctx.hookSecret)) {
      json(res, 403, { ok: false, reason: "forbidden" });
      return;
    }
    let body: { pushId?: unknown; updates?: unknown };
    try {
      body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString("utf8"));
    } catch {
      json(res, 400, { ok: false, reason: "bad request" });
      return;
    }
    const session = typeof body.pushId === "string" ? this.sessions.get(body.pushId) : undefined;
    if (!session || session.closed || session.release) {
      json(res, 200, { ok: false, reason: "推送会话无效，请重试" });
      return;
    }
    const updates = parseUpdates(body.updates);
    if (!updates) {
      json(res, 200, { ok: false, reason: "推送内容无法解析" });
      return;
    }
    try {
      const release = await this.ctx.locks.acquire(session.projectId, this.ctx.config.lockTimeoutMs);
      if (session.closed) {
        release();
        console.warn(`[git-gateway] pre-receive project=${session.projectId} user=${session.userId} refs=${updates.length} result=aborted ms=${Date.now() - startedAt}`);
        json(res, 200, { ok: false, reason: "推送已中断" });
        return;
      }
      session.release = release;
      session.untrack = this.ctx.locks.trackWriter(session.projectId);
    } catch (e) {
      if (e instanceof LockTimeoutError) {
        console.warn(`[git-gateway] pre-receive project=${session.projectId} user=${session.userId} refs=${updates.length} result=repo_busy ms=${Date.now() - startedAt}`);
        json(res, 200, { ok: false, reason: "repo_busy：正在处理其他操作，请稍后重试。本次推送全部未写入。" });
        return;
      }
      throw e;
    }
    try {
      await this.ctx.hooks.onPushLocked?.(session.projectId);
      const reason = await checkPush(session.projectId, session.userId, updates);
      console.log(
        `[git-gateway] pre-receive project=${session.projectId} user=${session.userId} refs=${updates.length} result=${reason ? "denied" : "ok"} ms=${Date.now() - startedAt}`,
      );
      json(res, 200, reason ? { ok: false, reason } : { ok: true });
    } catch (e) {
      console.error("[git-gateway] push check failed:", e);
      json(res, 200, { ok: false, reason: "PRD-Lab 暂时无法检查推送权限，本次推送全部拒绝，请稍后重试" });
    }
  }
}

export function parseContentLength(raw: string | string[] | undefined): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function extractToken(authz: string | undefined): string | null {
  if (!authz) return null;
  if (authz.startsWith("Basic ")) {
    const raw = Buffer.from(authz.slice(6).trim(), "base64").toString("utf8");
    const i = raw.indexOf(":");
    if (i < 0) return null;
    const pw = raw.slice(i + 1);
    return pw.startsWith("prd_") ? pw : null;
  }
  if (authz.startsWith("Bearer ")) {
    const t = authz.slice(7).trim();
    return t.startsWith("prd_") ? t : null;
  }
  return null;
}

function parseUpdates(v: unknown): RefUpdate[] | null {
  if (!Array.isArray(v) || v.length > 10_000) return null;
  const out: RefUpdate[] = [];
  for (const it of v) {
    const o = it as Partial<RefUpdate> | null;
    if (!o || typeof o.ref !== "string" || typeof o.oldOid !== "string" || typeof o.newOid !== "string") return null;
    if (!/^[0-9a-f]{40}$/.test(o.oldOid) || !/^[0-9a-f]{40}$/.test(o.newOid)) return null;
    out.push({ ref: o.ref, oldOid: o.oldOid, newOid: o.newOid });
  }
  return out;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function text(res: ServerResponse, status: number, body: string, closeConnection = false): void {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    ...(closeConnection ? { connection: "close" } : {}),
  });
  res.end(body);
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}
