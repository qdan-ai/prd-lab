import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { ApiClient } from "./api-client";
import {
  COLLAB_API,
  CollabOpError,
  MAIN_REF,
  STATE_LABEL,
  fail,
  flatCards,
  getCollabProject,
  getCollabVersion,
  getMe,
  listCollabProjects,
  listCollabVersions,
  versionBranchRef,
  type ActionResponse,
  type CollabMember,
  type CollabProject,
  type CollabVersionCard,
  type DescriptionItem,
  type IndexCheckResponse,
  type MemberCandidate,
  type PreviewLinkResponse,
  type VersionDetailResponse,
} from "./collab-api";
import { readCollabRc, writeCollabRc, type CollabRc } from "./collab-rc";
import {
  configureCredentialHelper,
  credentialArgs,
  excludeLocally,
  git,
  gitIdentity,
  gitOk,
  headOid,
  isAncestor,
  isDirty,
  isRootOnly,
  listRemotes,
  remoteUrl,
  repoRoot,
  revParse,
} from "./git";
import { readProjectRc } from "./rc";

/**
 * 协同项目在本机的动作（设计 T8 / P4），CLI 子命令与 `prd mcp` 共用。
 * 失败一律抛 {@link CollabOpError}，由调用方决定输出与退出码；不读写旧项目的任何状态。
 */

export type Log = (msg: string) => void;
/** 交互式选择/输入；非交互场景不传，需要时直接报错并给出候选。 */
export type Ask = (question: string, choices?: string[]) => Promise<string>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const UNSUPPORTED_MESSAGE = "此类项目不支持该命令（只用于协同项目），项目状态未做任何改动";

export function unsupported(): CollabOpError {
  return new CollabOpError(400, "unsupported_project_kind", UNSUPPORTED_MESSAGE);
}

/** vid 不是协同版本时：若它是旧项目的方案则提示不支持，否则按不存在处理（只读，不改任何状态）。 */
export async function requireCollabVersion(client: ApiClient, vid: string) {
  const detail = await getCollabVersion(client, vid);
  if (detail) return detail;
  const legacy = await client.get(`/api/v1/versions/${vid}`);
  if (legacy.status === 200) throw unsupported();
  throw new CollabOpError(404, "not_found", `没有找到协同版本 ${vid}`);
}

/** pid 不是协同项目时：若它是旧项目则提示不支持，否则按不存在处理（只读，不改任何状态）。 */
export async function requireCollabProject(client: ApiClient, pid: string): Promise<CollabProject> {
  const project = await getCollabProject(client, pid);
  if (project) return project;
  const legacy = await client.get(`/api/v1/projects/${pid}`);
  if (legacy.status === 200) throw unsupported();
  throw new CollabOpError(404, "not_found", `没有找到协同项目 ${pid}`);
}

function projectSummary(p: CollabProject) {
  return { id: p.id, name: p.name, myRole: p.myRole };
}

/** 定位协同项目：--project（ID 或名称）> 工作目录 .prdrc.json。 */
export async function resolveCollabProject(client: ApiClient, cwd: string, projectArg?: string): Promise<CollabProject> {
  if (projectArg) {
    if (UUID_RE.test(projectArg)) {
      const p = await getCollabProject(client, projectArg);
      if (p) return p;
      throw new CollabOpError(404, "not_found", `没有找到协同项目 ${projectArg}`);
    }
    const list = await listCollabProjects(client);
    const hit = list.filter((p) => p.name === projectArg);
    if (hit.length === 1) return hit[0]!;
    if (hit.length > 1) {
      throw new CollabOpError(409, "ambiguous_project", `有多个名为「${projectArg}」的协同项目，请改传项目 ID`, {
        candidates: hit.map(projectSummary),
      });
    }
    throw new CollabOpError(404, "not_found", `没有找到协同项目「${projectArg}」`);
  }
  const rc = readCollabRc(cwd);
  if (rc) {
    const p = await getCollabProject(client, rc.projectId);
    if (p) return p;
    throw new CollabOpError(404, "not_found", `.prdrc.json 关联的协同项目 ${rc.projectId} 不存在或你已无权访问`);
  }
  const fromRemote = readProjectRc(cwd) ? null : detectCollabRemote(cwd, client.endpoint);
  if (fromRemote) {
    const p = await getCollabProject(client, fromRemote.projectId);
    if (p) return p;
    throw new CollabOpError(404, "not_found", `Git 远端 ${fromRemote.remote} 指向的协同项目 ${fromRemote.projectId} 不存在或你已无权访问`);
  }
  let candidates: ReturnType<typeof projectSummary>[] = [];
  try {
    candidates = (await listCollabProjects(client)).filter((p) => p.myRole !== null).map(projectSummary);
  } catch {
    // 列表拿不到时只给提示
  }
  throw new CollabOpError(
    400,
    "collab_project_required",
    "当前目录未关联协同项目：传 --project <项目ID或名称>，或先 prd pull --project <项目ID> 拉取，或 prd project create <名称> --type collab 新建",
    { candidates },
  );
}

function requireMember(p: CollabProject): void {
  if (p.myRole === null) throw new CollabOpError(403, "not_member", "你不是该协同项目的成员，不能拉取或推送");
  if (p.repoStatus !== "ready") throw new CollabOpError(409, "repo_not_ready", "协同项目还没有初始化完成，请稍后再试");
}

function cardSummary(c: CollabVersionCard) {
  return { id: c.id, number: c.number, name: c.name, state: c.state, author: c.author.name, behindTarget: c.behindTarget };
}

/** P4 第 2–4 步：定位本次推送的版本，并检查状态。 */
export async function resolveDraftVersion(
  client: ApiClient,
  project: CollabProject,
  me: { id: string },
  opts: { cwd: string; versionArg?: string; ask?: Ask },
): Promise<CollabVersionCard> {
  const cards = flatCards(await listCollabVersions(client, project.id, true));
  let card: CollabVersionCard | undefined;
  if (opts.versionArg) {
    const arg = opts.versionArg;
    card = UUID_RE.test(arg) ? cards.find((c) => c.id === arg) : cards.find((c) => c.number.toLowerCase() === arg.toLowerCase());
    if (!card) throw new CollabOpError(404, "not_found", `项目里没有版本 ${arg}`);
  } else {
    const rc = readCollabRc(opts.cwd);
    if (rc?.projectId === project.id && rc.versionId) card = cards.find((c) => c.id === rc.versionId);
    if (!card) {
      const drafts = cards.filter((c) => c.author.id === me.id && c.state === "draft");
      if (drafts.length === 0) {
        throw new CollabOpError(
          409,
          "no_draft_version",
          `你在该项目还没有草稿版本：先新建版本，例如 prd version create ${project.id} "<名称>" --number <编号> --goal "<目标>" --description "<描述>"`,
          { mine: cards.filter((c) => c.author.id === me.id).map(cardSummary) },
        );
      }
      if (drafts.length === 1) card = drafts[0];
      else if (opts.ask) {
        const picked = await opts.ask(
          "你有多个草稿版本，选一个（输入编号）",
          drafts.map((d) => `${d.number}  ${d.name}`),
        );
        card = drafts.find((d) => d.number.toLowerCase() === picked.trim().toLowerCase() || d.id === picked.trim());
        if (!card) throw new CollabOpError(400, "validation_error", `没有编号为 ${picked} 的草稿版本`);
      } else {
        throw new CollabOpError(409, "multiple_draft_versions", "你有多个草稿版本，请用 --version <编号或版本ID> 选一个（选过后记在 .prdrc.json）", {
          candidates: drafts.map(cardSummary),
        });
      }
    }
  }
  if (!card) throw new CollabOpError(404, "not_found", "没有找到要推送的版本");
  if (card.author.id !== me.id) throw new CollabOpError(403, "forbidden_role", `版本 ${card.number} 不是你的，只有版本作者可以推送`);
  if (card.state === "pending") {
    throw new CollabOpError(409, "version_pending", `版本 ${card.number} 已申请定稿，撤回后再改：prd version withdraw ${card.id}`);
  }
  if (card.state === "finalizing") throw new CollabOpError(409, "version_finalizing", `版本 ${card.number} 正在定稿处理中，请稍后再试`);
  if (card.state !== "draft") {
    throw new CollabOpError(409, "version_not_draft", `版本 ${card.number} 已${STATE_LABEL[card.state]}，不能再推送${card.state === "final" ? "；要改请新增修订" : ""}`);
  }
  return card;
}

function gitUrlFor(endpoint: string, pid: string): string {
  return `${endpoint.replace(/\/+$/, "")}/git/${pid}.git`;
}

const UUID_IN_PATH = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.git\/?$/;

/** 远端地址是否形如 `<endpoint>/git/<项目UUID>.git`；协议、主机、端口与路径前缀都要和当前 endpoint 一致，否则不猜。 */
export function collabProjectIdFromUrl(url: string, endpoint: string): string | null {
  let u: URL;
  let e: URL;
  try {
    u = new URL(url);
    e = new URL(endpoint);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.origin !== e.origin) return null;
  const prefix = `${e.pathname.replace(/\/+$/, "")}/git/`;
  if (!u.pathname.startsWith(prefix)) return null;
  const m = UUID_IN_PATH.exec(u.pathname.slice(prefix.length));
  return m ? m[1]! : null;
}

/**
 * 没有 .prdrc.json 的目录（例如原生 git clone 下来的协同仓库）：按 Git 远端识别协同项目，origin 优先。
 * 只认指向当前已登录 endpoint 的 `/git/<项目UUID>.git`。
 */
export function detectCollabRemote(cwd: string, endpoint: string): { projectId: string; remote: string } | null {
  try {
    // 没装 git、不是仓库都按「未关联」处理，旧项目流程不受影响
    if (!existsSync(cwd) || !repoRoot(cwd)) return null;
    const remotes = listRemotes(cwd);
    const ordered = [...remotes.filter((r) => r === "origin"), ...remotes.filter((r) => r !== "origin")];
    for (const r of ordered) {
      const url = remoteUrl(cwd, r);
      const projectId = url ? collabProjectIdFromUrl(url, endpoint) : null;
      if (projectId) return { projectId, remote: r };
    }
  } catch {
    return null;
  }
  return null;
}

function originOf(url: string): string {
  return new URL(url).origin;
}

/** 在仓库里配置指向本项目的远端与凭证助手；返回远端名。 */
export function ensureRemote(cwd: string, endpoint: string, project: CollabProject, rc: CollabRc | null): string {
  const url = gitUrlFor(endpoint, project.id);
  const remotes = listRemotes(cwd);
  let name: string | undefined;
  if (rc?.projectId === project.id && rc.gitRemote && remotes.includes(rc.gitRemote)) name = rc.gitRemote;
  if (!name) name = remotes.find((r) => remoteUrl(cwd, r) === url);
  if (!name) {
    const same = remotes.filter((r) => {
      const u = remoteUrl(cwd, r);
      return !!u && collabProjectIdFromUrl(u, endpoint) === project.id;
    });
    name = same.includes("origin") ? "origin" : same[0];
    // 等价地址（例如结尾多一个 /）：沿用用户原有的远端地址，不改写
    if (name) {
      configureCredentialHelper(cwd, originOf(url));
      excludeLocally(cwd, ".prdrc.json");
      return name;
    }
  }
  if (!name) {
    name = ["origin", "prd", "prd-lab"].find((n) => !remotes.includes(n)) ?? `prd-${project.id.slice(0, 8)}`;
    gitOk(cwd, ["remote", "add", name, url]);
  } else if (remoteUrl(cwd, name) !== url) {
    gitOk(cwd, ["remote", "set-url", name, url]);
  }
  configureCredentialHelper(cwd, originOf(url));
  excludeLocally(cwd, ".prdrc.json");
  return name;
}

function trackingRef(remote: string, ref: string): string {
  return `refs/remotes/${remote}/${ref.replace(/^refs\/heads\//, "")}`;
}

function networkError(action: string, r: { stderr: string; stdout: string }): CollabOpError {
  const text = (r.stderr || r.stdout).trim();
  if (/401|Authentication failed|could not read Username/i.test(text)) {
    return new CollabOpError(401, "unauthorized", `${action}失败：令牌无效或已撤销，请运行 prd login 重新授权。\n${text}`);
  }
  return new CollabOpError(502, "git_failed", `${action}失败：${text}`);
}

/** 取远端引用到本地跟踪引用；远端不存在的引用（例如还没创建的维护线）返回 null。 */
export function fetchRefs(cwd: string, remote: string, origin: string, refs: string[]): Map<string, string | null> {
  const ls = git(cwd, [...credentialArgs(origin), "ls-remote", remote, ...refs]);
  if (ls.code !== 0) throw networkError("读取远端", ls);
  const present = new Set(
    ls.stdout
      .split("\n")
      .map((l) => l.split("\t")[1])
      .filter(Boolean),
  );
  const want = refs.filter((r) => present.has(r));
  if (want.length > 0) {
    const r = git(cwd, [...credentialArgs(origin), "fetch", "--no-tags", "-q", remote, ...want.map((x) => `+${x}:${trackingRef(remote, x)}`)]);
    if (r.code !== 0) throw networkError("拉取", r);
  }
  return new Map(refs.map((x) => [x, present.has(x) ? revParse(cwd, trackingRef(remote, x)) : null]));
}

export type MergeOutcome = "up-to-date" | "fast-forward" | "merged" | "initialized";

/** 把 oid 合入当前 HEAD。目标线只有平台初始提交且与本地历史无关时，自动 --allow-unrelated-histories（设计 T2）。 */
export function mergeIntoHead(cwd: string, oid: string, label: string): MergeOutcome {
  const head = headOid(cwd);
  if (!head) {
    const branch = git(cwd, ["symbolic-ref", "--short", "HEAD"]).stdout.trim() || "main";
    const r = git(cwd, ["checkout", "-q", "-B", branch, oid]);
    if (r.code !== 0) {
      throw new CollabOpError(409, "checkout_failed", `取出${label}失败（目录里可能有同名未跟踪文件）：${r.stderr.trim()}`);
    }
    return "initialized";
  }
  if (isAncestor(cwd, oid, head)) return "up-to-date";
  if (isAncestor(cwd, head, oid)) {
    gitOk(cwd, ["merge", "-q", "--ff-only", oid]);
    return "fast-forward";
  }
  const related = git(cwd, ["merge-base", head, oid]).code === 0;
  const args = ["merge", "-q", "--no-edit", "-m", `同步${label}`];
  if (!related) {
    if (!isRootOnly(cwd, oid)) {
      throw new CollabOpError(
        409,
        "unrelated_histories",
        `本地仓库与项目历史无关，且${label}已有定稿内容，不能自动合并。请在新目录 prd pull 后把资料拷入再推送`,
      );
    }
    args.push("--allow-unrelated-histories");
  }
  const r = git(cwd, [...args, oid]);
  if (r.code !== 0) {
    const conflicted = git(cwd, ["diff", "--name-only", "--diff-filter=U"]).stdout.split("\n").filter(Boolean);
    if (conflicted.length > 0) {
      throw new CollabOpError(
        409,
        "merge_conflict",
        `同步${label}时有冲突：请解决冲突文件后 git add 并 git commit，再运行 prd push`,
        { files: conflicted },
      );
    }
    throw new CollabOpError(409, "merge_failed", `同步${label}失败：${(r.stderr || r.stdout).trim()}`);
  }
  return "merged";
}

function targetLabel(targetRef: string): string {
  return targetRef === MAIN_REF ? "正式内容" : "维护线";
}

function requireRepo(cwd: string, hint: string): void {
  if (!repoRoot(cwd)) throw new CollabOpError(400, "not_git_repo", `当前目录不是 Git 仓库：${hint}`);
}

export interface CollabPushOptions {
  cwd: string;
  projectArg?: string;
  versionArg?: string;
  changeNote?: string;
  autoNote?: boolean;
  ask?: Ask;
  log: Log;
}

export interface CollabPushResult {
  kind: "collab";
  projectId: string;
  projectName: string;
  versionId: string;
  number: string;
  versionName: string;
  state: string;
  targetRef: string;
  commit: string;
  committed: boolean;
  synced: MergeOutcome;
  changeNote: string | null;
}

/** `prd push`（协同项目）：有未存档修改先提交 → 必要时同步目标线 → 推送到自己的版本分支（P4）。 */
export async function collabPush(client: ApiClient, o: CollabPushOptions): Promise<CollabPushResult> {
  requireRepo(o.cwd, "已有资料目录先 git init 再 prd push；新目录可先 prd pull --project <项目ID> 拉取正式内容");
  const project = await resolveCollabProject(client, o.cwd, o.projectArg);
  requireMember(project);
  const me = await getMe(client);
  const card = await resolveDraftVersion(client, project, me, { cwd: o.cwd, versionArg: o.versionArg, ask: o.ask });
  const rc = readCollabRc(o.cwd);
  const remote = ensureRemote(o.cwd, client.endpoint, project, rc);
  writeCollabRc(o.cwd, {
    kind: "collab",
    projectId: project.id,
    collabProject: project.name,
    versionId: card.id,
    versionNumber: card.number,
    gitRemote: remote,
    endpoint: client.endpoint,
  });

  let committed = false;
  let note: string | null = null;
  if (isDirty(o.cwd)) {
    note = o.changeNote ?? (o.autoNote ? `auto:${new Date().toISOString()}` : null);
    if (!note && o.ask) note = (await o.ask("提交说明（这次改了什么）")).trim() || null;
    if (!note) throw new CollabOpError(400, "change_note_required", "有未存档的修改：用 --change-note 写一句提交说明（或加 --auto-note）");
    const ident = gitIdentity(o.cwd);
    if (!ident.name || !ident.email) {
      const missing = [...(!ident.name ? ["user.name"] : []), ...(!ident.email ? ["user.email"] : [])];
      throw new CollabOpError(
        400,
        "git_identity_missing",
        `Git 尚未配置提交身份（缺少 ${missing.join("、")}）。请在当前项目目录运行：\n  git config --local user.name "${me.name}"\n  git config --local user.email "your-name@example.local"`,
        { missing, suggestedName: me.name },
      );
    }
    gitOk(o.cwd, ["add", "-A"]);
    const c = git(o.cwd, ["commit", "-q", "-m", note]);
    if (c.code !== 0) throw new CollabOpError(409, "git_failed", `存档失败：${(c.stderr || c.stdout).trim()}`);
    committed = true;
    o.log(`[prd] 已存档本地修改：${note}`);
  }
  if (!headOid(o.cwd)) throw new CollabOpError(400, "nothing_to_push", "当前目录还没有任何内容可推送");

  const detail = await requireCollabVersion(client, card.id);
  const branch = versionBranchRef(card.id);
  const origin = new URL(gitUrlFor(client.endpoint, project.id)).origin;
  const fetched = fetchRefs(o.cwd, remote, origin, [detail.targetRef, branch]);

  let synced: MergeOutcome = "up-to-date";
  const target = fetched.get(detail.targetRef);
  if (target) {
    synced = mergeIntoHead(o.cwd, target, targetLabel(detail.targetRef));
    if (synced !== "up-to-date") o.log(`[prd] 已同步${targetLabel(detail.targetRef)}最新内容`);
  }
  // 版本分支上可能有在别的机器推过的提交：先合进来，避免覆盖
  const remoteHead = fetched.get(branch);
  if (remoteHead && !isAncestor(o.cwd, remoteHead, headOid(o.cwd)!)) mergeIntoHead(o.cwd, remoteHead, "版本已上传的内容");

  const push = git(o.cwd, [...credentialArgs(origin), "push", "-q", remote, `HEAD:${branch}`]);
  if (push.code !== 0) {
    const text = (push.stderr || push.stdout).trim();
    if (/401|Authentication failed|could not read Username/i.test(text)) throw networkError("推送", push);
    throw new CollabOpError(409, "push_rejected", `推送被拒绝：${text}`);
  }
  const commit = headOid(o.cwd)!;
  const after = await requireCollabVersion(client, card.id);
  return {
    kind: "collab",
    projectId: project.id,
    projectName: project.name,
    versionId: card.id,
    number: card.number,
    versionName: card.name,
    state: after.version.state,
    targetRef: detail.targetRef,
    commit,
    committed,
    synced,
    changeNote: note,
  };
}

export interface CollabPullOptions {
  cwd: string;
  projectArg?: string;
  versionArg?: string;
  log: Log;
}

export interface CollabPullResult {
  kind: "collab";
  projectId: string;
  projectName: string;
  dir: string;
  versionId: string | null;
  targetRef: string;
  commit: string | null;
  outcome: MergeOutcome | "no-target";
}

/**
 * `prd pull`（协同项目）：目录还不是本项目仓库时取出正式内容；否则把当前版本目标线的最新内容合入（冲突交给用户）。
 * 旧项目目录（.prdrc.json 是普通项目）直接提示不支持。
 */
export async function collabPull(client: ApiClient, o: CollabPullOptions): Promise<CollabPullResult> {
  if (!o.projectArg && !readCollabRc(o.cwd) && readProjectRc(o.cwd)) throw unsupported();
  const project = await resolveCollabProject(client, o.cwd, o.projectArg);
  requireMember(project);
  if (!existsSync(o.cwd)) mkdirSync(o.cwd, { recursive: true });
  // 目录不在任何仓库里，或只是别的仓库（未关联本项目）的子目录：在该目录单独建仓库，不动外层仓库
  const root = repoRoot(o.cwd);
  const url = gitUrlFor(client.endpoint, project.id);
  if (!root || (realpathSync(root) !== realpathSync(o.cwd) && !listRemotes(root).some((r) => remoteUrl(root, r) === url))) {
    gitOk(o.cwd, ["init", "-q"]);
  }
  const rc = readCollabRc(o.cwd);
  const remote = ensureRemote(o.cwd, client.endpoint, project, rc);

  let versionId: string | null = null;
  let targetRef = MAIN_REF;
  const sameProject = rc?.projectId === project.id;
  const pick = o.versionArg ?? (sameProject ? rc?.versionId : undefined);
  if (pick) {
    const cards = flatCards(await listCollabVersions(client, project.id, true));
    const card = UUID_RE.test(pick) ? cards.find((c) => c.id === pick) : cards.find((c) => c.number.toLowerCase() === pick.toLowerCase());
    if (!card) throw new CollabOpError(404, "not_found", `项目里没有版本 ${pick}`);
    versionId = card.id;
    targetRef = (await requireCollabVersion(client, card.id)).targetRef;
  }
  if (headOid(o.cwd) && isDirty(o.cwd)) {
    throw new CollabOpError(409, "dirty_worktree", "有未存档的修改：先 git commit（或 prd push）再拉取");
  }
  const origin = new URL(gitUrlFor(client.endpoint, project.id)).origin;
  const fetched = fetchRefs(o.cwd, remote, origin, [targetRef]);
  const target = fetched.get(targetRef) ?? null;
  const outcome: CollabPullResult["outcome"] = target ? mergeIntoHead(o.cwd, target, targetLabel(targetRef)) : "no-target";

  writeCollabRc(o.cwd, {
    kind: "collab",
    projectId: project.id,
    collabProject: project.name,
    versionId: versionId ?? (sameProject ? rc?.versionId : undefined),
    versionNumber: sameProject || versionId ? rc?.versionNumber : undefined,
    gitRemote: remote,
    endpoint: client.endpoint,
  });
  return {
    kind: "collab",
    projectId: project.id,
    projectName: project.name,
    dir: resolve(o.cwd),
    versionId,
    targetRef,
    commit: headOid(o.cwd),
    outcome,
  };
}

/** 新建协同项目后：工作目录是 Git 仓库时配置远端与凭证助手，并写 .prdrc.json（不覆盖已有的旧项目配置）。 */
export function attachDirectory(cwd: string, endpoint: string, project: CollabProject): { rcWritten: boolean; remote: string | null } {
  if (readProjectRc(cwd)) return { rcWritten: false, remote: null };
  const existing = readCollabRc(cwd);
  if (existing && existing.projectId !== project.id) return { rcWritten: false, remote: null };
  const remote = repoRoot(cwd) ? ensureRemote(cwd, endpoint, project, existing) : null;
  writeCollabRc(cwd, {
    kind: "collab",
    projectId: project.id,
    collabProject: project.name,
    gitRemote: remote ?? undefined,
    endpoint,
  });
  return { rcWritten: true, remote };
}

/** `--expected-rev` 原文 → 非负整数；不合规报参数错误。 */
export function parseExpectedRev(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim())) throw new CollabOpError(400, "validation_error", `--expected-rev 必须是非负整数，收到「${raw}」`);
  return Number(raw.trim());
}

/**
 * 状态动作：submit / withdraw / approve / return（只调服务端，规则在服务端）。
 *
 * 乐观锁：给了 expectedRev 就原样交给服务端（与当前 rev 不符时先在本地报清楚，不发写请求）；
 * 没给时用刚读到的 rev，并在结果里写明本次动作针对的冻结提交（submittedOid），避免审核了一份、通过另一份而不自知。
 */
export async function collabVersionAction(
  client: ApiClient,
  vid: string,
  action: "submit" | "withdraw" | "approve" | "return" | "abandon" | "resume",
  body: (detail: VersionDetailResponse) => Record<string, unknown>,
  opts: { expectedRev?: number } = {},
) {
  const detail = await requireCollabVersion(client, vid);
  const current = detail.version.rev;
  const staleHint = `请先 prd version review ${vid} 重新查看内容与 rev`;
  if (opts.expectedRev !== undefined && opts.expectedRev !== current) {
    throw new CollabOpError(
      409,
      "state_changed",
      `版本已变化：你给的 rev=${opts.expectedRev}，当前 rev=${current}（状态：${STATE_LABEL[detail.version.state]}，内容提交 ${detail.version.headOid.slice(0, 12)}）。${staleHint}`,
      { expectedRev: opts.expectedRev, rev: current, state: detail.version.state, headOid: detail.version.headOid },
    );
  }
  const expectedRev = opts.expectedRev ?? current;
  const res = await client.postJson<ActionResponse>(COLLAB_API.versionAction(vid, action), {
    ...body(detail),
    expectedRev,
  });
  if ((res.status !== 200 && res.status !== 202) || !res.data) {
    if (res.error?.error_code === "state_changed") {
      throw new CollabOpError(res.status, "state_changed", `${res.error.message ?? "版本已变化"}（本次使用 rev=${expectedRev}）。${staleHint}`);
    }
    fail(res);
  }
  // 冻结提交：申请看动作后的版本（冻结值 / 创建者直接定稿的提交）；通过、退回看动作前的待审核版本
  const submittedOid =
    action === "submit"
      ? res.data.version.headOid
      : action === "approve" || action === "return"
        ? detail.version.headOid
        : null;
  return { detail, response: res.data, status: res.status, expectedRev, expectedRevGiven: opts.expectedRev !== undefined, submittedOid };
}

/** `prd version edit`：修改草稿版本的名称、目标、描述（PATCH /api/collab/v1/versions/:vid）。 */
export async function collabVersionEdit(
  client: ApiClient,
  vid: string,
  patch: { name?: string; goal?: string; description?: DescriptionItem[] },
  opts: { expectedRev?: number } = {},
) {
  if (patch.name === undefined && patch.goal === undefined && patch.description === undefined) {
    throw new CollabOpError(400, "validation_error", "至少传一个 --name、--goal 或 --description");
  }
  const detail = await requireCollabVersion(client, vid);
  const current = detail.version.rev;
  if (opts.expectedRev !== undefined && opts.expectedRev !== current) {
    throw new CollabOpError(
      409,
      "state_changed",
      `版本已变化：你给的 rev=${opts.expectedRev}，当前 rev=${current}（状态：${STATE_LABEL[detail.version.state]}）。请刷新版本详情后重试`,
      { expectedRev: opts.expectedRev, rev: current, state: detail.version.state, headOid: detail.version.headOid },
    );
  }
  const expectedRev = opts.expectedRev ?? current;
  const res = await client.patchJson<ActionResponse>(COLLAB_API.version(vid), {
    ...patch,
    expectedRev,
  });
  if (res.status !== 200 || !res.data) fail(res);
  return { detail, response: res.data, expectedRev, expectedRevGiven: opts.expectedRev !== undefined };
}

/** `prd version index-check`：按当前可见提交预检 AGENTS.md 项目索引（不修改任何状态）。 */
export async function collabVersionIndexCheck(client: ApiClient, vid: string) {
  const detail = await requireCollabVersion(client, vid);
  const res = await client.get<IndexCheckResponse>(COLLAB_API.versionIndexCheck(vid));
  if (res.status !== 200 || !res.data) fail(res);
  return {
    kind: "collab" as const,
    versionId: detail.version.id,
    projectId: detail.version.projectId,
    number: detail.version.number,
    versionName: detail.version.name,
    state: detail.version.state,
    commitOid: res.data.commitOid,
    indexReport: res.data.indexReport,
  };
}

/** `prd version preview-link`：获取 1 小时在线预览地址（POST /versions/:vid/preview-link）。 */
export async function collabVersionPreviewLink(client: ApiClient, vid: string, path?: string) {
  const detail = await requireCollabVersion(client, vid);
  const res = await client.postJson<PreviewLinkResponse>(
    COLLAB_API.versionPreviewLink(vid),
    path ? { path } : {},
  );
  if (res.status !== 200 || !res.data) fail(res);
  return {
    kind: "collab" as const,
    versionId: detail.version.id,
    projectId: detail.version.projectId,
    number: detail.version.number,
    versionName: detail.version.name,
    state: detail.version.state,
    url: res.data.url,
    expiresAt: res.data.expiresAt,
  };
}

/** `prd member list`：查看协同项目成员列表。 */
export async function collabMemberList(client: ApiClient, pid: string) {
  const project = await requireCollabProject(client, pid);
  const res = await client.get<{ contractVersion: number; members: CollabMember[] }>(COLLAB_API.projectMembers(project.id));
  if (res.status !== 200 || !res.data) fail(res);
  return { kind: "collab" as const, projectId: project.id, projectName: project.name, members: res.data.members };
}

/** `prd member candidates`：查看可添加的站内账号候选（仅项目创建者）。 */
export async function collabMemberCandidates(client: ApiClient, pid: string) {
  const project = await requireCollabProject(client, pid);
  const res = await client.get<{ contractVersion: number; users: MemberCandidate[] }>(COLLAB_API.projectMemberCandidates(project.id));
  if (res.status !== 200 || !res.data) fail(res);
  return { kind: "collab" as const, projectId: project.id, projectName: project.name, users: res.data.users };
}

/** `prd member add`：按账号名或用户 ID 添加协同项目成员（仅创建者）。 */
export async function collabMemberAdd(
  client: ApiClient,
  pid: string,
  userOrId: string,
  role: "admin" | "member" = "member",
) {
  const project = await requireCollabProject(client, pid);
  const body = UUID_RE.test(userOrId) ? { userId: userOrId, role } : { name: userOrId, role };
  const res = await client.postJson<{ contractVersion: number; member: CollabMember }>(COLLAB_API.projectMembers(project.id), body);
  if (res.status !== 201 || !res.data) fail(res);
  return { kind: "collab" as const, projectId: project.id, projectName: project.name, member: res.data.member };
}

/** `prd member role`：修改成员角色为 admin 或 member（仅创建者）。 */
export async function collabMemberSetRole(client: ApiClient, pid: string, uid: string, role: "admin" | "member") {
  const project = await requireCollabProject(client, pid);
  const res = await client.patchJson<{ contractVersion: number; member: CollabMember }>(COLLAB_API.projectMember(project.id, uid), { role });
  if (res.status !== 200 || !res.data) fail(res);
  return { kind: "collab" as const, projectId: project.id, projectName: project.name, member: res.data.member };
}

/** `prd member remove`：移除协同项目成员（仅创建者）。 */
export async function collabMemberRemove(client: ApiClient, pid: string, uid: string) {
  const project = await requireCollabProject(client, pid);
  const res = await client.delete<{ contractVersion: number; removed: string }>(COLLAB_API.projectMember(project.id, uid));
  if (res.status !== 200 || !res.data) fail(res);
  return { kind: "collab" as const, projectId: project.id, projectName: project.name, removed: res.data.removed };
}

/** `prd version review`：只读，给审核人看内容、rev、冻结提交、索引检查与差异。 */
export async function collabVersionReview(client: ApiClient, vid: string) {
  const detail = await requireCollabVersion(client, vid);
  const diffRes = await client.get<{ base: string; head: string; files: Array<{ status: string; path: string; oldPath?: string }> }>(
    `/api/collab/v1/versions/${vid}/diff`,
  );
  return {
    kind: "collab" as const,
    version: detail.version,
    targetRef: detail.targetRef,
    rev: detail.version.rev,
    state: detail.version.state,
    submittedOid: detail.version.state === "pending" || detail.version.state === "finalizing" ? detail.version.headOid : null,
    headOid: detail.version.headOid,
    indexReport: detail.indexReport,
    lastAttempt: detail.lastAttempt,
    diff: diffRes.status === 200 && diffRes.data ? diffRes.data : null,
  };
}
