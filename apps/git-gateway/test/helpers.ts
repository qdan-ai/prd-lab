import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import {
  GATEWAY_INTERNAL_PREFIX,
  GATEWAY_SECRET_HEADER,
  INDEX_BEGIN_MARKER,
  INDEX_END_MARKER,
  apiTokens,
  collabRepos,
  collabVersions,
  db,
  generateApiToken,
  numberKeyOf,
  projectMembers,
  projects,
  users,
} from "@prd-lab/core";
import { DEFAULT_HOOKS_DIR, type GatewayConfig } from "../src/config";
import type { TestHooks } from "../src/context";
import { createGateway, type Gateway } from "../src/server";

// 测试环境：功能开关打开；令牌 pepper 若 .env 未提供则用测试值（gateway 子进程继承同一环境）
process.env.COLLAB_ENABLED = "1";
process.env.AUTH_SECRET ??= "git-gateway-test-pepper";
export const SECRET = "gw-test-internal-secret";
process.env.COLLAB_INTERNAL_SECRET = SECRET;

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const GATEWAY_DIR = path.resolve(HERE, "..");

export async function resetDb(): Promise<void> {
  if (!new URL(process.env.DATABASE_URL!).pathname.endsWith("_test")) throw new Error("refuse to reset non-test db");
  await db.execute(sql`SET FOREIGN_KEY_CHECKS = 0`);
  for (const t of ["collab_final_attempts", "collab_versions", "collab_repos", "project_members", "share_links", "versions", "projects", "api_tokens", "users"]) {
    await db.execute(sql.raw(`TRUNCATE TABLE \`${t}\``));
  }
  await db.execute(sql`SET FOREIGN_KEY_CHECKS = 1`);
}

export type TUser = { id: string; name: string; token: string; tokenId: string };

export async function createUser(name: string, role: "admin" | "editor" = "editor"): Promise<TUser> {
  const id = randomUUID();
  await db.insert(users).values({ id, name, role });
  const t = generateApiToken();
  const tokenId = randomUUID();
  await db.insert(apiTokens).values({ id: tokenId, userId: id, name: "git", tokenHash: t.hash, tokenPrefix: t.prefix });
  return { id, name, token: t.plain, tokenId };
}

export async function createCollabProject(owner: TUser, visibility: "team" | "private" = "team"): Promise<string> {
  const id = randomUUID();
  await db.insert(projects).values({ id, name: `协同-${id.slice(0, 8)}`, ownerId: owner.id, visibility, kind: "collab" });
  await db.insert(collabRepos).values({ projectId: id, status: "initializing" });
  await db.insert(projectMembers).values({ projectId: id, userId: owner.id, role: "lead", addedBy: owner.id });
  return id;
}

export async function addMember(projectId: string, user: TUser, role: "admin" | "member" = "member"): Promise<void> {
  await db.insert(projectMembers).values({ projectId, userId: user.id, role });
}

export async function setRepoStatus(projectId: string, status: "initializing" | "ready" | "failed"): Promise<void> {
  await db.update(collabRepos).set({ status }).where(eq(collabRepos.projectId, projectId));
}

// ---------------- gateway ----------------

export function testConfig(gitDataDir: string, over: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    gitDataDir,
    internalSecret: SECRET,
    hooksDir: DEFAULT_HOOKS_DIR,
    lockTimeoutMs: 5000,
    maxPushBytes: 50 * 1024 * 1024,
    requestTimeoutMs: 120_000,
    recoverIntervalMs: 0,
    ...over,
  };
}

export function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), `prdlab-gw-${prefix}-`));
}

export async function startGateway(gitDataDir: string, hooks: TestHooks = {}, over: Partial<GatewayConfig> = {}): Promise<Gateway> {
  return createGateway(testConfig(gitDataDir, over), hooks);
}

/** 子进程模式（故障注入 / 重启恢复）：node --import tsx src/main.ts */
export type GatewayProc = { port: number; proc: ChildProcess; exited: Promise<number | null>; stop: () => Promise<void> };

const require = createRequire(path.join(GATEWAY_DIR, "package.json"));
const TSX_LOADER = require.resolve("tsx");

export async function spawnGateway(gitDataDir: string, env: Record<string, string> = {}): Promise<GatewayProc> {
  const proc = spawn(process.execPath, ["--import", TSX_LOADER, path.join(GATEWAY_DIR, "src/main.ts")], {
    cwd: GATEWAY_DIR,
    env: {
      ...process.env,
      PORT: "0",
      COLLAB_GW_HOST: "127.0.0.1",
      GIT_DATA_DIR: gitDataDir,
      COLLAB_GW_RECOVER_INTERVAL_MS: "0",
      COLLAB_GW_LOCK_TIMEOUT_MS: "5000",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<number | null>((resolve) => proc.on("exit", (code) => resolve(code)));
  let log = "";
  proc.stderr!.on("data", (d: Buffer) => { log += d.toString(); if (process.env.GW_DEBUG) process.stderr.write(d); });
  const port = await new Promise<number>((resolve, reject) => {
    let out = "";
    proc.stdout!.on("data", (d: Buffer) => {
      out += d.toString();
      const m = /listening on (\d+)/.exec(out);
      if (m) resolve(Number(m[1]));
    });
    void exited.then(() => reject(new Error(`gateway exited before listening:\n${out}\n${log}`)));
    setTimeout(() => reject(new Error(`gateway start timeout:\n${out}\n${log}`)), 30_000);
  });
  return {
    port,
    proc,
    exited,
    stop: async () => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGTERM");
        await exited;
      }
    },
  };
}

// ---------------- RPC ----------------

export type RpcResult<T = any> = { status: number; body: T }; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function rpc<T = any>(port: number, method: "GET" | "POST", p: string, body?: unknown): Promise<RpcResult<T>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await fetch(`http://127.0.0.1:${port}${GATEWAY_INTERNAL_PREFIX}${p}`, {
    method,
    headers: { [GATEWAY_SECRET_HEADER]: SECRET, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = res.headers.get("content-type") ?? "";
  return { status: res.status, body: (ct.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer())) as T };
}

/** 模拟主站 T6a：建项目行 → RPC init → status=ready。 */
export async function initProject(port: number, owner: TUser, visibility: "team" | "private" = "team"): Promise<{ pid: string; mainOid: string }> {
  const pid = await createCollabProject(owner, visibility);
  const r = await rpc(port, "POST", `/repos/${pid}/init`, { requestId: `req-${pid}` });
  if (r.status !== 200) throw new Error(`init failed ${JSON.stringify(r.body)}`);
  await setRepoStatus(pid, "ready");
  return { pid, mainOid: r.body.mainOid };
}

/** 模拟主站新建版本：写 collab_versions → RPC 建分支。 */
export async function newVersion(
  port: number,
  pid: string,
  author: TUser,
  opts: { number: string; baseOid: string; revisionOf?: { seriesId: string; sourceFinalId: string } },
): Promise<string> {
  const id = randomUUID();
  await db.insert(collabVersions).values({
    id,
    projectId: pid,
    seriesId: opts.revisionOf?.seriesId ?? id,
    kind: opts.revisionOf ? "revision" : "primary",
    sourceFinalId: opts.revisionOf?.sourceFinalId ?? null,
    authorId: author.id,
    name: `版本 ${opts.number}`,
    number: opts.number,
    numberKey: numberKeyOf(opts.number),
    goal: `目标 ${opts.number}`,
    description: [{ kind: "新增", text: `初始描述 ${opts.number}` }],
    state: "draft",
    baseOid: opts.baseOid,
  });
  const r = await rpc(port, "POST", `/repos/${pid}/versions/${id}/branch`, { baseOid: opts.baseOid });
  if (r.status !== 200) throw new Error(`branch failed ${JSON.stringify(r.body)}`);
  return id;
}

export async function getVersionRow(id: string) {
  const [row] = await db.select().from(collabVersions).where(eq(collabVersions.id, id));
  return row!;
}

export async function setVersionState(id: string, state: "draft" | "pending" | "finalizing" | "final" | "abandoned"): Promise<void> {
  await db.update(collabVersions).set({ state, rev: sql`${collabVersions.rev} + 1` }).where(eq(collabVersions.id, id));
}

// ---------------- git 客户端 ----------------

const CLIENT_HOME = tempDir("client-home");

export function clientEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: CLIENT_HOME,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Tester",
    GIT_AUTHOR_EMAIL: "tester@example.com",
    GIT_COMMITTER_NAME: "Tester",
    GIT_COMMITTER_EMAIL: "tester@example.com",
    LC_ALL: "C",
  };
}

export type GitOut = { code: number; stdout: string; stderr: string };

/**
 * 客户端 git 一律异步：gateway 与测试同进程时，同步子进程会卡住事件循环，gateway 无法响应（死锁）。
 */
export function git(cwd: string, args: string[]): Promise<GitOut> {
  return new Promise((resolve) => {
    const p = spawn("git", args, { cwd, env: clientEnv() });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    p.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    p.on("close", (code) => resolve({ code: code ?? -1, stdout: stdout.trim(), stderr }));
  });
}

export async function gitOk(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed (${r.code}):\n${r.stderr}`);
  return r.stdout;
}

export function remoteUrl(port: number, pid: string, token: string): string {
  return `http://u:${token}@127.0.0.1:${port}/git/${pid}.git`;
}

/** 克隆并检出某版本分支（本地分支名 work）。 */
export async function cloneVersion(port: number, pid: string, user: TUser, versionId: string | null): Promise<string> {
  const dir = tempDir("wc");
  rmSync(dir, { recursive: true, force: true });
  await gitOk(tmpdir(), ["clone", "-q", remoteUrl(port, pid, user.token), dir]);
  if (versionId) await gitOk(dir, ["checkout", "-q", "-b", "work", `origin/versions/${versionId}`]);
  return dir;
}

export async function commitFiles(dir: string, files: Record<string, string>, message: string): Promise<string> {
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    writeFileSync(path.join(dir, p), content);
  }
  await gitOk(dir, ["add", "-A"]);
  await gitOk(dir, ["commit", "-q", "-m", message]);
  return gitOk(dir, ["rev-parse", "HEAD"]);
}

export function pushVersion(dir: string, versionId: string, force = false): Promise<GitOut> {
  return git(dir, ["push", ...(force ? ["--force"] : []), "origin", `HEAD:refs/heads/versions/${versionId}`]);
}

/** 合格的 AGENTS.md 项目索引 + 引用的文件。 */
export function indexFiles(pid: string, vid: string, doc = "docs/需求.md"): Record<string, string> {
  const index = {
    format: "prdlab-index/1",
    projectId: pid,
    versionId: vid,
    introduction: "测试项目",
    workGoal: "完成测试",
    documents: [{ path: doc, title: "需求" }],
    demos: [],
    readingOrder: [doc],
    constraints: [],
  };
  return {
    "AGENTS.md": ["# 说明", INDEX_BEGIN_MARKER, "## 项目索引", "", "```json prdlab-index", JSON.stringify(index, null, 2), "```", INDEX_END_MARKER, ""].join("\n"),
    [doc]: `# 需求 ${vid}\n`,
  };
}

export function bareRevParse(gitDataDir: string, pid: string, ref: string): string | null {
  const r = spawnSync("git", ["--git-dir", path.join(gitDataDir, `${pid}.git`), "rev-parse", "--verify", "-q", ref], { env: clientEnv(), encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function bareGit(gitDataDir: string, pid: string, args: string[]): GitOut {
  const r = spawnSync("git", ["--git-dir", path.join(gitDataDir, `${pid}.git`), ...args], { env: clientEnv(), encoding: "utf8" });
  return { code: r.status ?? -1, stdout: (r.stdout ?? "").trim(), stderr: r.stderr ?? "" };
}
