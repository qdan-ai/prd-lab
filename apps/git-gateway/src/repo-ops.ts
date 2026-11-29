import { existsSync } from "node:fs";
import { readdir, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { count, eq } from "drizzle-orm";
import {
  MAIN_REF,
  OID_RE,
  ZERO_OID,
  checkProjectIndex,
  collabVersions,
  db,
  getCollabProject,
  versionBranchRef,
  type CommitRecord,
  type CreateBranchResponse,
  type DiffEntry,
  type DiffResponse,
  type GcResponse,
  type IndexReport,
  type InitRepoResponse,
  type IsAncestorResponse,
  type LogResponse,
  type RefsResponse,
  type TreeEntry,
  type TreeResponse,
} from "@prd-lab/core";
import { inProjectLock, repoDir, type Ctx } from "./context";
import { GatewayFail, MSG } from "./errors";
import { getVersion } from "./store";

/** 平台写入的提交、标签使用的身份。 */
export const PLATFORM_NAME = "PRD-Lab";
export const PLATFORM_EMAIL = "noreply@prd-lab.local";
export const INIT_MESSAGE = "PRD-Lab 项目初始化";

// ---------------- 校验小工具 ----------------

export function requireOid(v: unknown, name: string): string {
  if (typeof v !== "string" || !OID_RE.test(v)) throw new GatewayFail("validation_error", `${name} 必须是 40 位提交号`);
  return v;
}

/** 仓库内相对路径：去掉首尾斜杠；拒绝 `.`、`..`、空段与 NUL。空串表示根目录。 */
export function normalizeRepoPath(v: unknown): string {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string" || v.includes("\0") || v.includes("\\")) throw new GatewayFail("validation_error", "path 不合法");
  const p = v.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!p) return "";
  if (p.split("/").some((s) => s === "" || s === "." || s === "..")) throw new GatewayFail("validation_error", "path 不合法");
  return p;
}

async function requireProject(projectId: string) {
  const project = await getCollabProject(projectId);
  if (!project) throw new GatewayFail("not_found", "项目不存在");
  return project;
}

/** 读接口：项目是协同项目且裸库存在。 */
async function readableRepo(ctx: Ctx, projectId: string): Promise<string> {
  const dir = repoDir(ctx, projectId);
  await requireProject(projectId);
  if (!existsSync(dir)) throw new GatewayFail("not_found", "仓库不存在");
  return dir;
}

async function requireCommit(ctx: Ctx, dir: string, oid: string): Promise<void> {
  if (!(await ctx.git.isCommit(dir, oid))) throw new GatewayFail("not_found", `提交不存在：${oid}`);
}

/** 平台写引用的 git 命令：登记为在途写进程（恢复删残留锁前会检查）。 */
export async function platformWrite(ctx: Ctx, projectId: string, dir: string, args: string[], input?: string): Promise<string> {
  const untrack = ctx.locks.trackWriter(projectId);
  try {
    return await ctx.git.ok(dir, args, { input });
  } finally {
    untrack();
  }
}

// ---------------- 初始化（T2 / T6a） ----------------

function platformIdentityEnv(): NodeJS.ProcessEnv {
  const now = `${Math.floor(Date.now() / 1000)} +0000`;
  return {
    GIT_AUTHOR_NAME: PLATFORM_NAME,
    GIT_AUTHOR_EMAIL: PLATFORM_EMAIL,
    GIT_AUTHOR_DATE: now,
    GIT_COMMITTER_NAME: PLATFORM_NAME,
    GIT_COMMITTER_EMAIL: PLATFORM_EMAIL,
    GIT_COMMITTER_DATE: now,
  };
}

/** 仓库配置由 gateway 写入（客户端不能改）。自动 gc 关闭：gc 只由 gateway 在项目锁内执行（T9）。 */
async function writeRepoConfig(ctx: Ctx, dir: string): Promise<void> {
  const settings: Array<[string, string]> = [
    ["core.hooksPath", ctx.config.hooksDir],
    ["receive.fsckObjects", "true"],
    ["receive.autogc", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
  ];
  for (const [k, v] of settings) await ctx.git.ok(dir, ["config", k, v]);
}

function initTrailer(projectId: string, requestId: string): string {
  return `${INIT_MESSAGE}\n\nPrd-Lab-Project: ${projectId}\nPrd-Lab-Request: ${requestId}\n`;
}

export async function initRepo(ctx: Ctx, projectId: string, body: { requestId?: unknown }): Promise<InitRepoResponse> {
  const requestId = body.requestId;
  if (typeof requestId !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(requestId)) {
    throw new GatewayFail("validation_error", "requestId 不合法");
  }
  const dir = repoDir(ctx, projectId);
  await requireProject(projectId);
  return inProjectLock(ctx, projectId, async () => {
    if (existsSync(dir)) {
      const main = await ctx.git.revParse(dir, MAIN_REF);
      if (main) {
        // 仓库已建成：只要平台初始提交标明的是本项目，就按幂等成功返回（不比 requestId——主站重放与重试会用新的
        // requestId，项目 ID 本身全局唯一）。已有本地历史的仓库合并后 main 可能有多个根，逐个找平台初始提交。
        const roots = (await ctx.git.ok(dir, ["rev-list", "--max-parents=0", MAIN_REF])).split("\n").filter(Boolean);
        for (const root of roots) {
          const msg = await ctx.git.ok(dir, ["log", "-1", "--format=%an%n%B", root]);
          if (msg.startsWith(`${PLATFORM_NAME}\n${INIT_MESSAGE}`) && msg.includes(`Prd-Lab-Project: ${projectId}\n`)) {
            await writeRepoConfig(ctx, dir);
            return { mainOid: main, created: false };
          }
        }
        throw new GatewayFail("idempotency_conflict", "仓库已存在，但找不到本项目的平台初始提交，需人工处理");
      }
      // 残留的半成品（没有 main）：只在项目还没有任何版本时清理重建
      const [{ n }] = (await db.select({ n: count() }).from(collabVersions).where(eq(collabVersions.projectId, projectId))) as [{ n: number }];
      if (n > 0) throw new GatewayFail("validation_error", "仓库状态异常且项目已有版本，需人工处理");
      await rm(dir, { recursive: true, force: true });
    }
    // 先在临时目录建好再改名，中途失败不会留下看似完整的仓库
    const tmp = `${dir}.init-${randomBytes(4).toString("hex")}`;
    try {
      await ctx.git.ok(tmp, ["init", "--bare", "-q", "--initial-branch=main"]);
      await writeRepoConfig(ctx, tmp);
      const emptyTree = await ctx.git.ok(tmp, ["mktree"], { input: "" });
      const commit = await ctx.git.ok(tmp, ["commit-tree", emptyTree, "-F", "-"], {
        input: initTrailer(projectId, requestId),
        env: platformIdentityEnv(),
      });
      await ctx.git.ok(tmp, ["update-ref", MAIN_REF, commit, ZERO_OID]);
      await rename(tmp, dir);
      return { mainOid: commit, created: true };
    } catch (e) {
      await rm(tmp, { recursive: true, force: true });
      throw e;
    }
  });
}

// ---------------- 新建版本分支 ----------------

export async function createBranch(ctx: Ctx, projectId: string, versionId: string, body: { baseOid?: unknown }): Promise<CreateBranchResponse> {
  const baseOid = requireOid(body.baseOid, "baseOid");
  let ref: string;
  try {
    ref = versionBranchRef(versionId);
  } catch {
    throw new GatewayFail("not_found", "版本不存在");
  }
  const dir = repoDir(ctx, projectId);
  const project = await requireProject(projectId);
  if (project.repoStatus !== "ready" || project.archivedAt) throw new GatewayFail("repo_not_ready", MSG.repoNotReady);
  return inProjectLock(ctx, projectId, async () => {
    const ver = await getVersion(db, versionId);
    if (!ver || ver.projectId !== projectId) throw new GatewayFail("not_found", "版本不存在");
    if (ver.baseOid !== baseOid) throw new GatewayFail("validation_error", "baseOid 与版本起点不一致", { baseOid: ver.baseOid });
    if (!(await ctx.git.isCommit(dir, baseOid))) throw new GatewayFail("validation_error", "起点提交不存在");
    const cur = await ctx.git.revParse(dir, ref);
    if (cur) {
      if (cur === baseOid) return { ref, oid: cur };
      throw new GatewayFail("validation_error", "版本分支已存在且已有内容", { oid: cur });
    }
    await platformWrite(ctx, projectId, dir, ["update-ref", ref, baseOid, ZERO_OID]);
    return { ref, oid: baseOid };
  });
}

// ---------------- gc（T9：持项目锁执行） ----------------

export async function gcRepo(ctx: Ctx, projectId: string): Promise<GcResponse> {
  const dir = await readableRepo(ctx, projectId);
  return inProjectLock(ctx, projectId, async () => {
    await platformWrite(ctx, projectId, dir, ["gc", "--quiet"]);
    return { ok: true as const };
  });
}

// ---------------- 残留锁清理（T6c 恢复第 1 步） ----------------

async function findLocks(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith(".lock")) out.push(p);
    }
  };
  await walk(path.join(dir, "refs"));
  // 更新 main 时 Git 还会锁 HEAD（HEAD 是指向 main 的符号引用）：prepare 后崩溃同样会留下 HEAD.lock（实测）
  for (const f of ["HEAD.lock", "packed-refs.lock"]) if (existsSync(path.join(dir, f))) out.push(path.join(dir, f));
  return out;
}

/**
 * 删除 refs/ 下遗留的 *.lock（以及仓库根的 HEAD.lock、packed-refs.lock）。必须在项目锁内调用，且本进程没有该项目的在途写引用子进程；
 * 否则跳过（返回 null），下一轮恢复再处理。
 */
export async function cleanupStaleLocks(ctx: Ctx, projectId: string): Promise<string[] | null> {
  if (ctx.locks.writerCount(projectId) > 0) return null;
  const dir = repoDir(ctx, projectId);
  if (!existsSync(dir)) return [];
  const locks = await findLocks(dir);
  for (const f of locks) {
    await unlink(f).catch(() => {});
    console.warn(`[git-gateway] removed stale lock ${path.relative(ctx.config.gitDataDir, f)}`);
  }
  return locks;
}

// ---------------- 读 ----------------

export async function readRefs(ctx: Ctx, projectId: string): Promise<RefsResponse> {
  const dir = await readableRepo(ctx, projectId);
  const out = await ctx.git.ok(dir, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)",
    "refs/heads",
    "refs/tags",
  ]);
  const res: RefsResponse = { main: "", versions: {}, maint: {}, tags: {} };
  for (const line of out.split("\n").filter(Boolean)) {
    const [ref, oid, type, peeled] = line.split("\0") as [string, string, string, string];
    if (ref === MAIN_REF) res.main = oid;
    else if (ref.startsWith("refs/heads/versions/")) res.versions[ref.slice("refs/heads/versions/".length)] = oid;
    else if (ref.startsWith("refs/heads/maint/")) res.maint[ref.slice("refs/heads/maint/".length)] = oid;
    else if (ref.startsWith("refs/tags/release/") && type === "tag") {
      res.tags[ref.slice("refs/tags/".length)] = { tagOid: oid, commitOid: peeled };
    }
  }
  return res;
}

export async function readTree(ctx: Ctx, projectId: string, q: URLSearchParams): Promise<TreeResponse> {
  const oid = requireOid(q.get("oid"), "oid");
  const p = normalizeRepoPath(q.get("path"));
  const dir = await readableRepo(ctx, projectId);
  await requireCommit(ctx, dir, oid);
  const spec = p ? `${oid}:${p}` : `${oid}^{tree}`;
  if (p) {
    const t = await ctx.git.run(dir, ["cat-file", "-t", spec]);
    if (t.code !== 0 || t.stdout.toString().trim() !== "tree") throw new GatewayFail("not_found", "目录不存在");
  }
  const out = await ctx.git.run(dir, ["ls-tree", "-l", "-z", spec]);
  if (out.code !== 0) throw new GatewayFail("not_found", "目录不存在");
  const entries: TreeEntry[] = [];
  for (const rec of out.stdout.toString("utf8").split("\0").filter(Boolean)) {
    const tab = rec.indexOf("\t");
    const [, type, entryOid, size] = rec.slice(0, tab).split(/ +/) as [string, string, string, string];
    const name = rec.slice(tab + 1);
    if (type !== "blob" && type !== "tree") continue; // 子模块等不展示
    entries.push({ path: p ? `${p}/${name}` : name, name, type, size: type === "blob" ? Number(size) : null, oid: entryOid });
  }
  return { commitOid: oid, path: p, entries };
}

export async function readBlob(ctx: Ctx, projectId: string, q: URLSearchParams): Promise<{ data: Buffer; blobOid: string }> {
  const oid = requireOid(q.get("oid"), "oid");
  const p = normalizeRepoPath(q.get("path"));
  if (!p) throw new GatewayFail("validation_error", "path 不能为空");
  const dir = await readableRepo(ctx, projectId);
  await requireCommit(ctx, dir, oid);
  const blobOid = await ctx.git.revParse(dir, `${oid}:${p}`);
  if (!blobOid || (await ctx.git.objectType(dir, blobOid)) !== "blob") throw new GatewayFail("not_found", "文件不存在");
  const data = await ctx.git.run(dir, ["cat-file", "blob", blobOid]);
  if (data.code !== 0) throw new GatewayFail("not_found", "文件不存在");
  return { data: data.stdout, blobOid };
}

const LOG_FORMAT = "%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cI%x1f%s%x1f%b%x1e";

export async function readLog(ctx: Ctx, projectId: string, q: URLSearchParams): Promise<LogResponse> {
  const to = requireOid(q.get("to"), "to");
  const exclude = q.get("exclude") ? requireOid(q.get("exclude"), "exclude") : null;
  const limitRaw = q.get("limit");
  const limit = limitRaw ? Number(limitRaw) : 200;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new GatewayFail("validation_error", "limit 须为 1..1000");
  const dir = await readableRepo(ctx, projectId);
  await requireCommit(ctx, dir, to);
  if (exclude) await requireCommit(ctx, dir, exclude);
  const args = ["log", `--format=${LOG_FORMAT}`, "-n", String(limit + 1), to];
  if (exclude) args.push(`^${exclude}`);
  args.push("--");
  const out = await ctx.git.ok(dir, args);
  const commits: CommitRecord[] = [];
  for (const rec of out.split("\x1e")) {
    const r = rec.replace(/^\n+/, "");
    if (!r) continue;
    const [oid, parents, authorName, authorEmail, authoredAt, committedAt, subject, body] = r.split("\x1f") as string[];
    commits.push({
      oid: oid!,
      parents: parents ? parents.split(" ") : [],
      authorName: authorName!,
      authorEmail: authorEmail!,
      authoredAt: new Date(authoredAt!).toISOString(),
      committedAt: new Date(committedAt!).toISOString(),
      subject: subject!,
      body: (body ?? "").replace(/\n+$/, ""),
    });
  }
  const truncated = commits.length > limit;
  return { commits: commits.slice(0, limit), truncated };
}

export async function readDiff(ctx: Ctx, projectId: string, q: URLSearchParams): Promise<DiffResponse> {
  const from = requireOid(q.get("from"), "from");
  const to = requireOid(q.get("to"), "to");
  const dir = await readableRepo(ctx, projectId);
  await requireCommit(ctx, dir, from);
  await requireCommit(ctx, dir, to);
  const ns = (await ctx.git.run(dir, ["diff", "--name-status", "-z", "-M", from, to, "--"])).stdout.toString("utf8").split("\0");
  const num = (await ctx.git.run(dir, ["diff", "--numstat", "-z", "-M", from, to, "--"])).stdout.toString("utf8").split("\0");
  const counts = new Map<string, { additions: number | null; deletions: number | null }>();
  for (let i = 0; i < num.length; i++) {
    const tok = num[i]!;
    if (!tok) continue;
    const [a, d, rest] = tok.split("\t") as [string, string, string];
    let p = rest;
    if (rest === "") {
      p = num[i + 2]!;
      i += 2;
    }
    counts.set(p, { additions: a === "-" ? null : Number(a), deletions: d === "-" ? null : Number(d) });
  }
  const files: DiffEntry[] = [];
  for (let i = 0; i < ns.length; i++) {
    const st = ns[i]!;
    if (!st) continue;
    const c = st[0];
    if (c === "R" || c === "C") {
      const oldPath = ns[i + 1]!;
      const p = ns[i + 2]!;
      i += 2;
      files.push({ status: c === "R" ? "renamed" : "added", path: p, ...(c === "R" ? { oldPath } : {}), ...(counts.get(p) ?? { additions: null, deletions: null }) });
    } else {
      const p = ns[i + 1]!;
      i += 1;
      const status = c === "A" ? "added" : c === "D" ? "deleted" : "modified";
      files.push({ status, path: p, ...(counts.get(p) ?? { additions: null, deletions: null }) });
    }
  }
  return { from, to, files };
}

export async function readIsAncestor(ctx: Ctx, projectId: string, q: URLSearchParams): Promise<IsAncestorResponse> {
  const ancestor = requireOid(q.get("ancestor"), "ancestor");
  const descendant = requireOid(q.get("descendant"), "descendant");
  const dir = await readableRepo(ctx, projectId);
  await requireCommit(ctx, dir, ancestor);
  await requireCommit(ctx, dir, descendant);
  return { ancestor, descendant, result: await ctx.git.isAncestor(dir, ancestor, descendant) };
}

/** 在某提交上跑 AGENTS.md 项目索引检查（P7）。 */
export async function indexReportAt(ctx: Ctx, dir: string, commit: string): Promise<IndexReport> {
  const md = await ctx.git.readFile(dir, commit, "AGENTS.md");
  const paths = await ctx.git.listPaths(dir, commit);
  return checkProjectIndex(md ? md.toString("utf8") : null, (p) => paths.has(p));
}

export async function indexCheck(ctx: Ctx, projectId: string, body: { oid?: unknown }): Promise<IndexReport> {
  const oid = requireOid(body.oid, "oid");
  const dir = await readableRepo(ctx, projectId);
  await requireCommit(ctx, dir, oid);
  return indexReportAt(ctx, dir, oid);
}
