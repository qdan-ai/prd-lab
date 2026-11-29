import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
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
 * 推送：pre-receive 钩子回调 /internal/hook/pre-receive 时取项目锁（对象已收完并建好索引），
 * 锁一直持有到该 http-backend 进程退出，保证推送检查与写引用之间不会插入状态变化。
 */

type PushSession = {
  projectId: string;
  userId: string;
  closed: boolean;
  release: (() => void) | null;
  /** 取得项目锁后才登记为在途写引用进程（之前 receive-pack 不可能持有引用锁） */
  untrack: (() => void) | null;
};

export class GitHttp {
  private sessions = new Map<string, PushSession>();

  constructor(private readonly ctx: Ctx) {}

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

    this.forward(req, res, url, projectId, user.userId, m![2] === "git-receive-pack");
    return true;
  }

  private forward(req: IncomingMessage, res: ServerResponse, url: URL, projectId: string, userId: string, isReceive: boolean): void {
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
    const enc = req.headers["content-encoding"];
    if (typeof enc === "string" && enc) env.HTTP_CONTENT_ENCODING = enc;
    const proto = req.headers["git-protocol"];
    if (typeof proto === "string" && proto) env.GIT_PROTOCOL = proto;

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

    const cgi = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "pipe"] });
    let received = 0;
    let aborted = false;
    const abort = (status: number, msg: string) => {
      if (aborted) return;
      aborted = true;
      cgi.kill("SIGKILL");
      if (!res.headersSent) text(res, status, msg);
      else res.destroy();
    };
    req.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received > config.maxPushBytes) abort(413, "推送内容超过上限\n");
    });
    req.pipe(cgi.stdin);
    cgi.stdin.on("error", () => {});
    res.on("close", () => {
      // 客户端断开：钩子放行（已持项目锁）后不杀进程，让 receive-pack 自然结束，避免写引用中途被杀留下锁；
      // 之前的阶段直接结束（receive-pack 读到 EOF 退出，或其钩子回调因会话已关闭被拒）。
      if (!res.writableFinished && !session?.release) cgi.kill("SIGKILL");
    });

    let head = Buffer.alloc(0);
    let headersDone = false;
    cgi.stdout.on("data", (chunk: Buffer) => {
      if (aborted) return;
      if (headersDone) {
        res.write(chunk);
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
      res.writeHead(status, headers);
      headersDone = true;
      res.write(head.subarray(idx + sep));
    });
    cgi.stderr.on("data", (d: Buffer) => process.stderr.write(`[http-backend ${projectId}] ${d}`));
    cgi.on("error", (e) => {
      console.error("[git-gateway] http-backend spawn failed:", e);
      abort(500, "internal error\n");
    });
    cgi.on("close", () => {
      onClose?.();
      if (aborted) return;
      if (!headersDone) text(res, 500, "internal error\n");
      else res.end();
    });
  }

  /**
   * pre-receive 回调：{ pushId, updates } → { ok, reason }。在这里取项目锁（超时整批拒绝 repo_busy），
   * 锁交给推送会话，http-backend 退出时释放；数据库不可用时整批拒绝。
   */
  async handleHook(req: IncomingMessage, res: ServerResponse): Promise<void> {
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
        json(res, 200, { ok: false, reason: "推送已中断" });
        return;
      }
      session.release = release;
      session.untrack = this.ctx.locks.trackWriter(session.projectId);
    } catch (e) {
      if (e instanceof LockTimeoutError) {
        json(res, 200, { ok: false, reason: "repo_busy：正在处理其他操作，请稍后重试。本次推送全部未写入。" });
        return;
      }
      throw e;
    }
    try {
      await this.ctx.hooks.onPushLocked?.(session.projectId);
      const reason = await checkPush(session.projectId, session.userId, updates);
      json(res, 200, reason ? { ok: false, reason } : { ok: true });
    } catch (e) {
      console.error("[git-gateway] push check failed:", e);
      json(res, 200, { ok: false, reason: "PRD-Lab 暂时无法检查推送权限，本次推送全部拒绝，请稍后重试" });
    }
  }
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

export function text(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(body);
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}
