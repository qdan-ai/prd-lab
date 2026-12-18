import { createInterface } from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { CAC } from "cac";
import type { ApiClient } from "../lib/api-client";
import { readClientOrExit } from "../lib/client";
import {
  COLLAB_API,
  CollabOpError,
  STATE_LABEL,
  describeItems,
  fail,
  getCollabProject,
  getCollabVersion,
  listCollabVersions,
  newOpId,
  parseDescriptionArg,
  type ActionResponse,
  type CollabProject,
  type CollabVersionCard,
  type VersionDetailResponse,
  type VersionListResponse,
} from "../lib/collab-api";
import {
  attachDirectory,
  collabMemberAdd,
  collabMemberCandidates,
  collabMemberList,
  collabMemberRemove,
  collabMemberSetRole,
  collabPull,
  collabPush,
  collabVersionAction,
  collabVersionEdit,
  collabVersionIndexCheck,
  collabVersionPreviewLink,
  collabVersionReview,
  detectCollabRemote,
  parseExpectedRev,
  type Ask,
  type CollabPushResult,
} from "../lib/collab-ops";
import { readCollabRc, writeCollabRc, type CollabRc } from "../lib/collab-rc";
import { confirmDestructive } from "../lib/confirm";
import { answerCredential, parseCredentialInput } from "../lib/git-credential";
import { runMcpServer } from "../lib/mcp";
import { outputResult, type OutputOptions } from "../lib/output";
import { readProjectRc, readUserRc } from "../lib/rc";

/**
 * 协同项目的 CLI 分支与新增动词（设计 T8 / D10）。
 * 旧项目（upload/repo）的命令与输出不经过这里；新增动词对旧项目直接提示「此类项目不支持」，不改任何状态。
 */

/** 协同命令的统一失败输出：形状同 outputError，额外带 details（候选列表、冲突文件等）。 */
export function collabFail(e: unknown, opts: OutputOptions): never {
  if (!(e instanceof CollabOpError)) {
    if (e instanceof Error) e = new CollabOpError(500, "internal_error", e.message);
    else throw e;
  }
  const err = e as CollabOpError;
  if (opts.json) {
    console.error(
      JSON.stringify({
        error_code: err.error_code,
        message: err.message,
        status: err.status,
        ...(err.details ? { details: err.details } : {}),
      }),
    );
  } else {
    console.error(`[prd] 失败：HTTP ${err.status} ${err.error_code}${err.message ? ` ${err.message}` : ""}`);
    const candidates = err.details?.candidates as Array<Record<string, unknown>> | undefined;
    if (candidates?.length) {
      for (const c of candidates) console.error(`      ${c.id}  ${c.number ?? ""}  "${c.name}"${c.state ? `  [${STATE_LABEL[c.state as keyof typeof STATE_LABEL] ?? c.state}]` : ""}`);
    }
    const files = err.details?.files as string[] | undefined;
    if (files?.length) for (const f of files) console.error(`      冲突：${f}`);
  }
  process.exit(1);
}

export async function runCollab<T>(opts: OutputOptions, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    collabFail(e, opts);
  }
}

/** 只在真正的终端里交互；JSON / MCP / 管道场景一律不提问，缺信息直接报错并给候选。 */
export function terminalAsk(enabled: boolean): Ask | undefined {
  if (!enabled || !process.stdin.isTTY) return undefined;
  return async (question, choices) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    if (choices?.length) for (const c of choices) process.stderr.write(`  ${c}\n`);
    const ans = (await rl.question(`${question}: `)).trim();
    rl.close();
    return ans;
  };
}

/**
 * 取选项的原始字符串：cac（mri）会把形如数字的值转成数字（`--number 1.10` → 1.1），
 * 编号、描述、opId 等必须按原文。取命令行里最后一次出现的值；没有时退回解析值。
 */
export function rawFlag(flag: string, parsed: unknown): string | undefined {
  const argv = process.argv;
  for (let i = argv.length - 1; i >= 2; i--) {
    const a = argv[i]!;
    if (a === `--${flag}` && i + 1 < argv.length) return argv[i + 1];
    if (a.startsWith(`--${flag}=`)) return a.slice(flag.length + 3);
  }
  return parsed === undefined || parsed === null || parsed === true ? undefined : String(parsed);
}

// ---------------------------------------------------------------------------------------------
// 现有命令的协同分支

export function renderCollabProjectLine(p: { id: string; name: string; visibility: "team" | "private"; ownedByMe?: boolean }): string {
  const vis = p.visibility === "team" ? "团队" : "私有";
  const mine = p.ownedByMe ? " · 我建" : "";
  return `${p.id}  "${p.name}"  [${vis}${mine} · 协同项目]\n  (协同项目：用 prd list versions ${p.id} 查看版本)`;
}

function cardLine(c: CollabVersionCard, indent = ""): string {
  const flags = [
    STATE_LABEL[c.state],
    c.behindTarget ? "落后于目标线" : "",
    c.onMaintenance ? "维护线" : "",
    c.tagName ? c.tagName : "",
  ].filter(Boolean);
  return `${indent}${c.id}  ${c.number}  "${c.name}"  [${flags.join(" · ")}]  by=${c.author.name}  commits=${c.commitCount}`;
}

export async function printCollabVersions(client: ApiClient, pid: string, opts: OutputOptions): Promise<void> {
  const list = await runCollab(opts, () => listCollabVersions(client, pid));
  outputResult({ kind: "collab" as const, projectId: pid, ...list }, opts, (d: VersionListResponse) => {
    if (d.versions.length === 0) return "(还没有版本：prd version create <pid> <名称> --number <编号> 新建)";
    return d.versions
      .map((v) => [cardLine(v), ...v.revisions.map((r) => cardLine(r, "  └ "))].join("\n"))
      .join("\n");
  });
}

/** 位置参数 <name> 的原文（cac 会把纯数字名称转成数字）：`version create <pid> <name>` 的第 4 个词。 */
function rawPositionalName(parsed: string): string {
  const i = process.argv.indexOf("version create");
  const v = i >= 0 ? process.argv[i + 2] : undefined;
  return v !== undefined && String(parsed) === String(Number(v)) ? v : String(parsed);
}

export async function collabVersionCreate(
  client: ApiClient,
  pid: string,
  name: string,
  opts: OutputOptions & { number?: string; goal?: string; description?: string; revisionOf?: string },
): Promise<void> {
  const detail = await runCollab(opts, async () => {
    const body: Record<string, unknown> = { name: rawPositionalName(name) };
    const number = rawFlag("number", opts.number);
    const goal = rawFlag("goal", opts.goal);
    if (number !== undefined) body.number = number;
    if (goal !== undefined) body.goal = goal;
    const description = parseDescriptionArg(rawFlag("description", opts.description));
    if (description) body.description = description;
    const revisionOf = rawFlag("revision-of", opts.revisionOf);
    if (revisionOf) body.sourceFinalId = revisionOf;
    else if (body.number === undefined) {
      throw new CollabOpError(400, "validation_error", "协同项目新建版本需要 --number <编号>（修订用 --revision-of <定稿版本ID>，编号可省略）");
    }
    const res = await client.postJson<VersionDetailResponse>(COLLAB_API.projectVersions(pid), body);
    if (res.status !== 201 || !res.data) fail(res);
    return res.data;
  });
  // P4：在本项目目录里新建的版本，记为当前版本
  const rc = readCollabRc(process.cwd());
  if (rc?.projectId === pid) writeCollabRc(process.cwd(), { ...rc, versionId: detail.version.id, versionNumber: detail.version.number });
  outputResult({ kind: "collab" as const, ...detail }, opts, (d) =>
    [
      `[prd] ✓ 新建版本 ${d.version.number} "${d.version.name}" (${d.version.id})`,
      `      起点：${d.version.kind === "revision" ? "该系列当前定稿（修订）" : "当前正式内容"}；目标线：${d.targetRef}`,
      `      推送：在项目目录 prd push --version ${d.version.number}`,
    ].join("\n"),
  );
}

export async function collabProjectCreate(
  client: ApiClient,
  name: string,
  opts: OutputOptions & { visibility: string },
): Promise<void> {
  const project = await runCollab(opts, async () => {
    const res = await client.postJson<{ project: CollabProject }>(COLLAB_API.projects, {
      name,
      visibility: opts.visibility === "team" ? "team" : "private",
      requestId: randomUUID(),
    });
    if ((res.status !== 201 && res.status !== 200) || !res.data) fail(res);
    return res.data.project;
  });
  let attached: { rcWritten: boolean; remote: string | null } = { rcWritten: false, remote: null };
  try {
    attached = attachDirectory(process.cwd(), client.endpoint, project);
  } catch (e) {
    console.error(`[prd] 提示：项目已建好，但配置当前目录失败：${(e as Error).message}`);
  }
  outputResult({ kind: "collab" as const, project, directory: { cwd: process.cwd(), ...attached } }, opts, (d) =>
    [
      `[prd] ✓ 新建协同项目 "${d.project.name}" (${d.project.id})${d.project.repoStatus === "ready" ? "" : `（仓库状态：${d.project.repoStatus}）`}`,
      d.directory.remote
        ? `      当前目录已配置 Git 远端 ${d.directory.remote}（凭证由 prd 提供）`
        : `      当前目录不是 Git 仓库：在资料目录运行 prd pull --project ${d.project.id} 取出项目`,
      `      下一步：prd version create ${d.project.id} "<名称>" --number <编号> 新建版本，再 prd push`,
    ].join("\n"),
  );
}

/** 分享目标：旧方案 ID → null（走原逻辑）；协同项目 ID 或协同目录 → 系统方案 ID。 */
export async function resolveCollabShareTarget(
  client: ApiClient,
  vidArg: string | undefined,
): Promise<{ versionId: string; project: CollabProject } | null> {
  if (vidArg) {
    const probe = await client.get(`/api/v1/versions/${vidArg}/shares`);
    if (probe.status !== 404) return null;
    const project = await getCollabProject(client, vidArg).catch(() => null);
    return project ? { versionId: project.systemVersionId, project } : null;
  }
  const assoc = collabAssociation(process.cwd(), client.endpoint);
  if (!assoc) return null;
  const project = await getCollabProject(client, assoc.rc.projectId);
  if (!project) throw new CollabOpError(404, "not_found", `当前目录关联的协同项目 ${assoc.rc.projectId} 不存在或你已无权访问`);
  return { versionId: project.systemVersionId, project };
}

/** doctor 末尾：当前协同项目、版本、状态、是否落后。只读。 */
/**
 * 当前目录关联的协同项目：.prdrc.json（kind=collab）优先；没有任何 .prdrc.json 时，
 * 按 Git 远端（origin 优先）识别指向当前 endpoint 的 `/git/<项目UUID>.git`。都不是返回 null。
 */
export function collabAssociation(cwd: string, endpoint: string | undefined): { rc: CollabRc; source: "rc" | "remote"; remote?: string } | null {
  const rc = readCollabRc(cwd);
  if (rc) return { rc, source: "rc" };
  if (!endpoint || readProjectRc(cwd)) return null;
  const hit = detectCollabRemote(cwd, endpoint);
  return hit ? { rc: { kind: "collab", projectId: hit.projectId, gitRemote: hit.remote }, source: "remote", remote: hit.remote } : null;
}

export async function doctorCollabLines(): Promise<string[]> {
  const user = readUserRc();
  const assoc = collabAssociation(process.cwd(), user?.endpoint);
  if (!assoc) return [];
  const rc = assoc.rc;
  const lines =
    assoc.source === "rc"
      ? [`  ℹ 工作目录 .prdrc.json  (协同项目 ${rc.collabProject ?? ""} ${rc.projectId})`]
      : [`  ℹ 当前目录无 .prdrc.json，但 Git 远端 ${assoc.remote} 指向协同项目 ${rc.projectId}（prd push / pull 时会写入 .prdrc.json）`];
  if (!user) return lines;
  const { ApiClient } = await import("../lib/api-client");
  const client = new ApiClient({ endpoint: user.endpoint, token: user.token });
  try {
    const project = await getCollabProject(client, rc.projectId);
    if (!project) return [...lines, `  ⚠ 协同项目不存在或你已无权访问`];
    const role = project.myRole ? { lead: "创建者", admin: "管理员", member: "成员" }[project.myRole] : "非成员（只能查看）";
    lines.push(
      `  ℹ 协同项目：${project.name}（${role}）· 正式内容：${project.official ? `${project.official.number} ${project.official.name}` : "还没有正式内容"}`,
    );
    if (!rc.versionId) {
      lines.push(`  ℹ 当前版本：未选定（prd push 时按草稿版本自动选择或提示）`);
      return lines;
    }
    const detail = await getCollabVersion(client, rc.versionId);
    if (!detail) return [...lines, `  ⚠ 当前版本 ${rc.versionNumber ?? rc.versionId} 不存在`];
    const v = detail.version;
    lines.push(
      `  ℹ 当前版本：${v.number} "${v.name}"（${STATE_LABEL[v.state]}）${v.behindTarget ? " · 已落后于目标线，prd push 会先同步" : " · 未落后"}`,
    );
    if (v.state === "draft" && v.lastReason) lines.push(`  ℹ 最近一次退回/失败原因：${v.lastReason}`);
  } catch (e) {
    lines.push(`  ⚠ 读取协同项目状态失败：${(e as Error).message}`);
  }
  return lines;
}

/** `prd doctor --json` 用的结构化协同目录状态（只读）。 */
export async function doctorCollabState(cwd: string): Promise<Record<string, unknown> | null> {
  const user = readUserRc();
  const assoc = collabAssociation(cwd, user?.endpoint);
  if (!assoc) return null;
  const rc = assoc.rc;
  const base: Record<string, unknown> = {
    kind: "collab",
    source: assoc.source,
    projectId: rc.projectId,
    ...(rc.collabProject ? { projectName: rc.collabProject } : {}),
    ...(assoc.remote ? { gitRemote: assoc.remote } : rc.gitRemote ? { gitRemote: rc.gitRemote } : {}),
    ...(rc.versionId ? { versionId: rc.versionId } : {}),
    ...(rc.versionNumber ? { versionNumber: rc.versionNumber } : {}),
  };
  if (!user) return base;
  const { ApiClient } = await import("../lib/api-client");
  const client = new ApiClient({ endpoint: user.endpoint, token: user.token });
  try {
    const project = await getCollabProject(client, rc.projectId);
    if (!project) return { ...base, warning: "协同项目不存在或你已无权访问" };
    base.project = {
      id: project.id,
      name: project.name,
      visibility: project.visibility,
      myRole: project.myRole,
      repoStatus: project.repoStatus,
      official: project.official,
    };
    if (rc.versionId) {
      const detail = await getCollabVersion(client, rc.versionId);
      if (detail) {
        const v = detail.version;
        base.version = {
          id: v.id,
          number: v.number,
          name: v.name,
          state: v.state,
          rev: v.rev,
          behindTarget: v.behindTarget,
          hasContent: v.hasContent,
          lastReason: v.lastReason,
          targetRef: detail.targetRef,
        };
      } else {
        base.warning = `当前版本 ${rc.versionNumber ?? rc.versionId} 不存在`;
      }
    }
  } catch (e) {
    base.warning = `读取协同项目状态失败：${(e as Error).message}`;
  }
  return base;
}

export function printCollabPush(r: CollabPushResult, opts: OutputOptions): void {
  outputResult(r, opts, (d) =>
    [
      `[prd] ✓ 已推送到版本 ${d.number} "${d.versionName}"（${STATE_LABEL[d.state as keyof typeof STATE_LABEL] ?? d.state}）`,
      `      提交 ${d.commit.slice(0, 12)}${d.synced !== "up-to-date" ? "；推送前已同步目标线最新内容" : ""}`,
      `      做完后申请定稿：prd version submit ${d.versionId} --description "<最终描述>"`,
    ].join("\n"),
  );
}

// ---------------------------------------------------------------------------------------------
// 新增动词

function actionText(action: string, r: ActionResponse): string {
  const v = r.version;
  const head = `${v.number} "${v.name}"`;
  switch (r.result) {
    case "pending": {
      const lines = [`[prd] ✓ 已申请定稿 ${head}，等待项目创建者审核`];
      if (r.indexReport && !r.indexReport.ok) {
        lines.push("      项目索引检查（通过时不合格会被退回）：");
        for (const p of r.indexReport.problems) lines.push(`      - ${p.message}${p.path ? `（${p.path}）` : ""}`);
      }
      return lines.join("\n");
    }
    case "final":
      return `[prd] ✓ ${head} 已定稿${v.tagName ? `（${v.tagName}）` : ""}`;
    case "executing":
      return `[prd] ${head} 定稿处理中，稍后用 prd list versions ${v.projectId} 查看结果`;
    case "abandoned":
      return `[prd] ✓ ${head} 已放弃`;
    default:
      return action === "return" ? `[prd] ✓ 已退回 ${head}，版本回到草稿` : `[prd] ✓ ${head} 已回到草稿`;
  }
}

type ActionRun = { response: ActionResponse; expectedRev: number; expectedRevGiven: boolean; submittedOid: string | null };

const FROZEN_VERB: Record<string, string> = { submit: "申请", approve: "通过", return: "退回" };

function printAction(action: string, r: ActionRun, opts: OutputOptions): void {
  const extra =
    action in FROZEN_VERB ? { submittedOid: r.submittedOid, expectedRev: r.expectedRev, expectedRevGiven: r.expectedRevGiven } : {};
  outputResult({ kind: "collab" as const, ...r.response, ...extra }, opts, (d) => {
    const lines = [actionText(action, d)];
    if (action in FROZEN_VERB && r.submittedOid) {
      lines.push(
        `      本次${FROZEN_VERB[action]}的冻结提交为 ${r.submittedOid.slice(0, 12)}（rev=${r.expectedRev}${r.expectedRevGiven ? "，按 --expected-rev" : "，未指定 --expected-rev，用的是刚读到的 rev"}）`,
      );
    }
    return lines.join("\n");
  });
}

function expectedRevOf(opts: { expectedRev?: unknown }) {
  return parseExpectedRev(rawFlag("expected-rev", opts.expectedRev));
}

function printReview(r: Awaited<ReturnType<typeof collabVersionReview>>, opts: OutputOptions): void {
  outputResult(r, opts, (d) => {
    const v = d.version;
    const lines = [
      `${v.number} "${v.name}"  [${STATE_LABEL[v.state]}]  by=${v.author.name}  rev=${d.rev}`,
      d.submittedOid ? `冻结提交：${d.submittedOid.slice(0, 12)}（${d.submittedOid}）` : `当前内容提交：${d.headOid.slice(0, 12)}`,
      `目标线：${d.targetRef}`,
    ];
    if (v.goal) lines.push(`目标：${v.goal}`);
    if (v.description.length) lines.push("描述：", describeItems(v.description));
    if (d.indexReport) {
      lines.push(d.indexReport.ok ? "项目索引检查：通过" : "项目索引检查（不合格，通过时会被退回）：");
      for (const p of d.indexReport.problems) lines.push(`- ${p.message}${p.path ? `（${p.path}）` : ""}`);
    }
    if (d.diff) {
      lines.push(`改动文件（${d.diff.files.length}）：`);
      for (const f of d.diff.files.slice(0, 50)) lines.push(`  ${f.status}  ${f.oldPath ? `${f.oldPath} → ` : ""}${f.path}`);
      if (d.diff.files.length > 50) lines.push(`  …… 另有 ${d.diff.files.length - 50} 个文件`);
    }
    if (v.state === "pending") lines.push(`通过：prd version approve ${v.id} --expected-rev ${d.rev}`, `退回：prd version return ${v.id} --expected-rev ${d.rev} --reason "<原因>"`);
    return lines.join("\n");
  });
}

export function registerCollabCommands(cli: CAC): void {
  cli
    .command("pull [dir]", "协同项目：目录不是本项目仓库时取出正式内容，否则把当前版本目标线的最新内容合入")
    .option("--project <idOrName>", "协同项目 ID 或名称（默认读 .prdrc.json）")
    .option("--version <numberOrId>", "按该版本的目标线同步（默认读 .prdrc.json）")
    .option("--json", "输出单行 JSON")
    .action(async (dir: string | undefined, opts: OutputOptions & { project?: string; version?: string }) => {
      const client = readClientOrExit();
      const log = (m: string) => (opts.json ? console.error(m) : console.log(m));
      const r = await runCollab(opts, () =>
        collabPull(client, {
          cwd: resolve(dir ?? "."),
          projectArg: rawFlag("project", opts.project),
          versionArg: rawFlag("version", opts.version),
          log,
        }),
      );
      outputResult(r, opts, (d) => {
        const what = d.targetRef === "refs/heads/main" ? "正式内容" : "维护线";
        const msg = {
          initialized: `已取出${what}`,
          "fast-forward": `已更新到${what}最新内容`,
          merged: `已合入${what}最新内容`,
          "up-to-date": `已是${what}最新内容`,
          "no-target": `维护线还没有内容，以系列当前定稿为准，无需同步`,
        }[d.outcome];
        return `[prd] ✓ ${d.projectName}：${msg}（${d.dir}）`;
      });
    });

  cli
    .command("version submit <vid>", "协同项目：申请定稿（附最终描述；创建者自己的版本直接定稿）")
    .option("--description <text>", "最终描述：每行一条，可带「新增: / 调整: / 修复:」；缺省沿用当前描述")
    .option("--op-id <id>", "重试时传同一个 opId，避免重复操作")
    .option("--expected-rev <n>", "乐观锁：只在版本 rev 仍为 n 时申请（缺省用刚读到的 rev）")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions & { description?: string; opId?: string; expectedRev?: unknown }) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () =>
        collabVersionAction(
          client,
          vid,
          "submit",
          (d) => ({
            description: parseDescriptionArg(rawFlag("description", opts.description)) ?? d.version.description ?? [],
            opId: rawFlag("op-id", opts.opId) ?? newOpId(),
          }),
          { expectedRev: expectedRevOf(opts) },
        ),
      );
      printAction("submit", r, opts);
    });

  cli
    .command("version withdraw <vid>", "协同项目：撤回定稿申请（回到草稿）")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () => collabVersionAction(client, vid, "withdraw", () => ({})));
      printAction("withdraw", r, opts);
    });

  cli
    .command("version approve <vid>", "协同项目：审核通过并定稿（仅项目创建者）")
    .option("--op-id <id>", "重试时传同一个 opId，避免重复定稿")
    .option("--expected-rev <n>", "乐观锁：只在版本 rev 仍为 n 时通过（先 prd version review 看内容与 rev）")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions & { opId?: string; expectedRev?: unknown }) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () =>
        collabVersionAction(client, vid, "approve", () => ({ opId: rawFlag("op-id", opts.opId) ?? newOpId() }), {
          expectedRev: expectedRevOf(opts),
        }),
      );
      printAction("approve", r, opts);
    });

  cli
    .command("version review <vid>", "协同项目：查看待审核版本的内容、rev、冻结提交、索引检查与改动文件（只读）")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions) => {
      const client = readClientOrExit();
      printReview(await runCollab(opts, () => collabVersionReview(client, vid)), opts);
    });

  cli
    .command("version return <vid>", "协同项目：退回定稿申请（仅项目创建者，需填原因）")
    .option("--reason <text>", "退回原因（必填）")
    .option("--expected-rev <n>", "乐观锁：只在版本 rev 仍为 n 时退回")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions & { reason?: string; expectedRev?: unknown }) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, async () => {
        const reason = (rawFlag("reason", opts.reason) ?? "").trim();
        if (!reason) throw new CollabOpError(400, "validation_error", "--reason 必填");
        return collabVersionAction(client, vid, "return", () => ({ reason }), { expectedRev: expectedRevOf(opts) });
      });
      printAction("return", r, opts);
    });

  cli
    .command("version edit <vid>", "协同项目：修改草稿版本的名称、目标或描述（编号不可改）")
    .option("--name <text>", "新的版本名称")
    .option("--goal <text>", "新的版本目标")
    .option("--description <text>", "新的版本描述：每行一条，可带「新增: / 调整: / 修复:」，或 JSON 数组")
    .option("--expected-rev <n>", "乐观锁：只在版本 rev 仍为 n 时修改")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions & { name?: string; goal?: string; description?: string; expectedRev?: unknown }) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () => {
        const name = rawFlag("name", opts.name);
        const goal = rawFlag("goal", opts.goal);
        const description = parseDescriptionArg(rawFlag("description", opts.description));
        return collabVersionEdit(
          client,
          vid,
          {
            ...(name !== undefined ? { name } : {}),
            ...(goal !== undefined ? { goal } : {}),
            ...(description !== undefined ? { description } : {}),
          },
          { expectedRev: expectedRevOf(opts) },
        );
      });
      outputResult(
        { kind: "collab" as const, ...r.response, expectedRev: r.expectedRev, expectedRevGiven: r.expectedRevGiven },
        opts,
        (d) => {
          const v = d.version;
          const lines = [`[prd] ✓ 已更新版本 ${v.number} "${v.name}"（rev=${v.rev}）`];
          if (v.goal) lines.push(`      目标：${v.goal}`);
          if (v.description.length) lines.push("      描述：", ...describeItems(v.description).split("\n").map((l) => `      ${l}`));
          return lines.join("\n");
        },
      );
    });

  cli
    .command("version index-check <vid>", "协同项目：按当前可见提交在服务端预检 AGENTS.md 项目索引")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () => collabVersionIndexCheck(client, vid));
      outputResult(r, opts, (d) => {
        const head = `${d.number} "${d.versionName}"（提交 ${d.commitOid.slice(0, 12)}）`;
        if (d.indexReport.ok) return `[prd] ✓ 项目索引检查通过：${head}`;
        return [
          `[prd] ✗ 项目索引不合格：${head}`,
          ...d.indexReport.problems.map((p) => `      - ${p.message}${p.path ? `（${p.path}）` : ""}`),
        ].join("\n");
      });
    });

  cli
    .command("version preview-link <vid> [path]", "协同项目：获取 1 小时在线预览地址")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, pathArg: string | undefined, opts: OutputOptions) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () => collabVersionPreviewLink(client, vid, pathArg));
      outputResult(r, opts, (d) =>
        [`[prd] ✓ 在线预览地址（${d.number} "${d.versionName}"）`, `      ${d.url}`, `      有效期至：${d.expiresAt}`].join("\n"),
      );
    });

  cli
    .command("version abandon <vid>", "协同项目：放弃草稿或待审核版本（编号仍保留不可复用，可随时恢复）")
    .option("--expected-rev <n>", "乐观锁：只在版本 rev 仍为 n 时放弃")
    .option("--yes", "跳过二次确认")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions & { expectedRev?: unknown; yes?: boolean }) => {
      const ok = await confirmDestructive(`确认放弃版本 ${vid}？（放弃后编号不可复用，可随时恢复）`, !!opts.yes);
      if (!ok) {
        outputResult({ cancelled: true, versionId: vid }, opts, () => "[prd] 已取消");
        return;
      }
      const client = readClientOrExit();
      const r = await runCollab(opts, () =>
        collabVersionAction(client, vid, "abandon", () => ({}), { expectedRev: expectedRevOf(opts) }),
      );
      printAction("abandon", r, opts);
    });

  cli
    .command("version resume <vid>", "协同项目：恢复已放弃的版本为草稿")
    .option("--expected-rev <n>", "乐观锁：只在版本 rev 仍为 n 时恢复")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions & { expectedRev?: unknown }) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () =>
        collabVersionAction(client, vid, "resume", () => ({}), { expectedRev: expectedRevOf(opts) }),
      );
      printAction("resume", r, opts);
    });

  const ROLE_LABEL: Record<string, string> = { lead: "创建者", admin: "管理员", member: "成员" };

  cli
    .command("member list <pid>", "协同项目：查看项目成员列表")
    .option("--json", "输出单行 JSON")
    .action(async (pid: string, opts: OutputOptions) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () => collabMemberList(client, pid));
      outputResult(r, opts, (d) =>
        d.members.length === 0
          ? "(无成员)"
          : d.members.map((m) => `${m.userId}  ${m.name}  [${ROLE_LABEL[m.role] ?? m.role}]  added=${m.addedAt}`).join("\n"),
      );
    });

  cli
    .command("member candidates <pid>", "协同项目：列出站内可添加的成员候选（仅项目创建者）")
    .option("--json", "输出单行 JSON")
    .action(async (pid: string, opts: OutputOptions) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () => collabMemberCandidates(client, pid));
      outputResult(r, opts, (d) =>
        d.users.length === 0
          ? "(无可添加账号)"
          : d.users.map((u) => `${u.id}  ${u.name}${u.isMember ? "  [已是成员]" : ""}`).join("\n"),
      );
    });

  cli
    .command("member add <pid> <userOrId>", "协同项目：按用户名或用户 ID 添加成员（仅项目创建者）")
    .option("--role <role>", "角色：member（默认）| admin", { default: "member" })
    .option("--json", "输出单行 JSON")
    .action(async (pid: string, userOrId: string, opts: OutputOptions & { role?: string }) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () => {
        const role = rawFlag("role", opts.role) ?? "member";
        if (role !== "member" && role !== "admin") {
          throw new CollabOpError(400, "validation_error", "--role 只能是 member 或 admin");
        }
        return collabMemberAdd(client, pid, String(userOrId), role);
      });
      outputResult(r, opts, (d) => `[prd] ✓ 已添加成员 ${d.member.name}（${ROLE_LABEL[d.member.role] ?? d.member.role}）`);
    });

  cli
    .command("member role <pid> <uid> <role>", "协同项目：修改成员角色为 admin 或 member（仅项目创建者）")
    .option("--json", "输出单行 JSON")
    .action(async (pid: string, uid: string, role: string, opts: OutputOptions) => {
      const client = readClientOrExit();
      const r = await runCollab(opts, () => {
        if (role !== "member" && role !== "admin") {
          throw new CollabOpError(400, "validation_error", "角色只能是 member 或 admin");
        }
        return collabMemberSetRole(client, pid, uid, role);
      });
      outputResult(r, opts, (d) => `[prd] ✓ 已将 ${d.member.name} 的角色调整为 ${ROLE_LABEL[d.member.role] ?? d.member.role}`);
    });

  cli
    .command("member remove <pid> <uid>", "协同项目：移除项目成员（仅项目创建者）")
    .option("--yes", "跳过二次确认")
    .option("--json", "输出单行 JSON")
    .action(async (pid: string, uid: string, opts: OutputOptions & { yes?: boolean }) => {
      const ok = await confirmDestructive(`确认从项目 ${pid} 移除成员 ${uid}？`, !!opts.yes);
      if (!ok) {
        outputResult({ cancelled: true, projectId: pid, userId: uid }, opts, () => "[prd] 已取消");
        return;
      }
      const client = readClientOrExit();
      const r = await runCollab(opts, () => collabMemberRemove(client, pid, uid));
      outputResult(r, opts, (d) => `[prd] ✓ 已移除成员 ${d.removed}`);
    });

  cli
    .command("auth git-credential [action]", "Git credential helper（由 git 调用：get / store / erase），从 ~/.prdrc 取令牌")
    .action(async (action: string | undefined) => {
      const chunks: Buffer[] = [];
      if (!process.stdin.isTTY) for await (const c of process.stdin) chunks.push(c as Buffer);
      const out = answerCredential(action, parseCredentialInput(Buffer.concat(chunks).toString("utf8")), readUserRc());
      if (out) process.stdout.write(out);
    });

  cli.command("mcp", "以 stdio MCP 服务运行（工具与 CLI 同一套命令）").action(async () => {
    await runMcpServer({ input: process.stdin, output: process.stdout });
  });
}

export { collabPush };

/** `prd push` 是否走协同项目：.prdrc.json 是协同项目，或没有旧配置且 --project 指向协同项目。探测失败一律按旧项目处理。 */
export async function isCollabPushTarget(client: ApiClient, cwd: string, projectArg: string | undefined): Promise<boolean> {
  if (readCollabRc(cwd)) return true;
  if (readProjectRc(cwd)) return false;
  // 原生 git clone 的协同仓库（没有 .prdrc.json）：Git 远端指向当前 endpoint 的 /git/<项目UUID>.git
  if (!projectArg) return collabAssociation(cwd, client.endpoint) !== null;
  try {
    const res = await client.get<{ projects: CollabProject[] }>(COLLAB_API.projects);
    if (res.status !== 200 || !res.data) return false;
    if (res.data.projects.some((p) => p.id === projectArg)) return true;
    if (!res.data.projects.some((p) => p.name === projectArg)) return false;
    // 同名时旧项目优先：旧版 CLI 会按名字找到那个旧项目，新版行为保持一致
    const legacy = await client.get<Array<{ name: string }>>("/api/v1/projects?view=switcher");
    return !(legacy.data ?? []).some((p) => p.name === projectArg);
  } catch {
    return false;
  }
}
