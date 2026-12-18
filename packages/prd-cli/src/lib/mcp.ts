import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { CLI_VERSION } from "./config";

/**
 * `prd mcp`：stdio MCP 服务（设计 D10 / T8，AC-19）。手写最小 JSON-RPC 2.0（换行分隔的消息），
 * 只实现 initialize、notifications/initialized、ping、tools/list、tools/call，不引入依赖。
 *
 * 每个工具都是一条 `prd … --json` 命令：MCP 以子进程运行同一个 prd 程序，行为、校验与错误码与 CLI 完全一致
 * （旧项目的列表、上传、分享，以及协同项目的全部动作）。子进程标准输入关闭、带 --no-interactive，不会卡在提问上。
 * 令牌失效时 CLI 以 401 与「请运行 prd login」退出，这里原样作为 isError 结果返回。
 */

export const MCP_PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "prd", version: CLI_VERSION };

export type ExecResult = { code: number; stdout: string; stderr: string };
export type Exec = (args: string[], cwd: string) => Promise<ExecResult>;

type JsonSchema = { type: "object"; properties: Record<string, unknown>; required?: string[] };
type Tool = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  argv: (a: Record<string, unknown>) => string[];
  /** dir 作为位置参数交给 CLI（push / pull）：目录不存在时由 CLI 自己处理（pull 会自动建目录），子进程在默认目录运行 */
  dirPositional?: true;
};

const str = (description: string) => ({ type: "string", description });
const bool = (description: string) => ({ type: "boolean", description });

function s(a: Record<string, unknown>, k: string): string | undefined {
  const v = a[k];
  return v === undefined || v === null || v === "" ? undefined : String(v);
}

/** 选项一律写成 `--flag=value`：值以 `-` 开头也不会被当成另一个选项。 */
function opt(flag: string, v: string | undefined): string[] {
  return v === undefined ? [] : [`${flag}=${v}`];
}

function need(a: Record<string, unknown>, k: string): string {
  const v = s(a, k);
  if (v === undefined) throw new McpArgError(`缺少参数 ${k}`);
  return v;
}

/** 位置参数：以 `-` 开头的值会被 CLI 当成选项，直接报参数错误，不放进 argv。 */
function checkPositional(k: string, v: string): string {
  if (v.startsWith("-")) throw new McpArgError(`参数 ${k} 不能以 - 开头：${v}`);
  return v;
}

function pos(a: Record<string, unknown>, k: string): string {
  return checkPositional(k, need(a, k));
}

function optPos(a: Record<string, unknown>, k: string): string[] {
  const v = s(a, k);
  return v === undefined ? [] : [checkPositional(k, v)];
}

class McpArgError extends Error {}

const REV = { type: "integer", description: "乐观锁：版本 rev（来自 review_version）；与当前不符时拒绝，缺省用刚读到的 rev 并在结果里写明冻结提交" };

const DIR = str("工作目录（绝对路径；默认为 prd mcp 启动时的目录）");

export const TOOLS: Tool[] = [
  {
    name: "doctor",
    description: "环境自检：检查登录态、主站可达性、CLI 版本、服务端是否开启协同项目、Git 身份与当前目录关联状态（建议首次操作前先调）",
    inputSchema: { type: "object", properties: { dir: DIR } },
    argv: () => ["doctor", "--json"],
  },
  {
    name: "list_projects",
    description: "列出可见项目（普通项目含方案与最新快照；协同项目 kind=collab）",
    inputSchema: { type: "object", properties: {} },
    argv: () => ["list", "projects", "--json"],
  },
  {
    name: "list_versions",
    description: "列出项目下的方案（普通项目）或版本卡（协同项目：编号、状态、作者、是否落后）",
    inputSchema: { type: "object", properties: { projectId: str("项目 ID") }, required: ["projectId"] },
    argv: (a) => ["list", "versions", pos(a, "projectId"), "--json"],
  },
  {
    name: "list_snapshots",
    description: "列出普通项目某方案下的版本时间轴",
    inputSchema: { type: "object", properties: { versionId: str("方案 ID") }, required: ["versionId"] },
    argv: (a) => ["list", "snapshots", pos(a, "versionId"), "--json"],
  },
  {
    name: "create_project",
    description: "新建项目；type=collab 建协同项目（并在工作目录是 Git 仓库时配置远端）",
    inputSchema: {
      type: "object",
      properties: { name: str("项目名"), visibility: str("private | team，默认 private"), type: str("upload（默认）| collab"), dir: DIR },
      required: ["name"],
    },
    argv: (a) => [
      "project",
      "create",
      pos(a, "name"),
      ...opt("--visibility", s(a, "visibility")),
      ...(s(a, "type") === "collab" ? ["--type", "collab"] : []),
      "--json",
    ],
  },
  {
    name: "create_version",
    description: "普通项目：新建方案；协同项目：新建版本（需 number；修订传 revisionOf）",
    inputSchema: {
      type: "object",
      properties: {
        projectId: str("项目 ID"),
        name: str("方案名 / 版本名称"),
        number: str("协同项目：版本编号，如 V1.3"),
        goal: str("协同项目：版本目标"),
        description: str("协同项目：描述，每行一条，可带「新增: / 调整: / 修复:」"),
        revisionOf: str("协同项目：修订的起点定稿版本 ID"),
        dir: DIR,
      },
      required: ["projectId", "name"],
    },
    argv: (a) => [
      "version",
      "create",
      pos(a, "projectId"),
      pos(a, "name"),
      ...opt("--number", s(a, "number")),
      ...opt("--goal", s(a, "goal")),
      ...opt("--description", s(a, "description")),
      ...opt("--revision-of", s(a, "revisionOf")),
      "--json",
    ],
  },
  {
    name: "push",
    description:
      "提交方案。普通项目：打包目录上传为新快照（需 changeNote；目录无 .prdrc.json 时传 project+version）。协同项目：存档本地修改并推送到自己的版本（必要时先同步目标线）",
    inputSchema: {
      type: "object",
      properties: {
        dir: DIR,
        changeNote: str("改动说明 / 提交说明"),
        autoNote: bool("自动生成说明"),
        project: str("项目名（普通项目）或协同项目 ID/名称"),
        version: str("方案名（普通项目）或版本编号/ID（协同项目）"),
        renderer: str("普通项目的预览方式：default | html-canvas | pm-canvas"),
        forceNew: bool("普通项目：内容与现有快照相同时强制新建独立快照"),
      },
    },
    dirPositional: true,
    argv: (a) => [
      "push",
      ...optPos(a, "dir"),
      ...opt("--change-note", s(a, "changeNote")),
      ...(a.autoNote === true ? ["--auto-note"] : []),
      ...opt("--project", s(a, "project")),
      ...opt("--version", s(a, "version")),
      ...opt("--renderer", s(a, "renderer")),
      ...(a.forceNew === true ? ["--force-new"] : []),
      "--no-interactive",
      "--json",
    ],
  },
  {
    name: "pull",
    description: "协同项目：取出正式内容，或把当前版本目标线的最新内容合入（冲突交给用户）",
    inputSchema: { type: "object", properties: { dir: DIR, project: str("协同项目 ID 或名称"), version: str("版本编号或 ID") } },
    dirPositional: true,
    argv: (a) => ["pull", ...optPos(a, "dir"), ...opt("--project", s(a, "project")), ...opt("--version", s(a, "version")), "--json"],
  },
  {
    name: "submit_version",
    description: "协同项目：申请定稿（附最终描述；创建者自己的版本直接定稿）",
    inputSchema: {
      type: "object",
      properties: {
        versionId: str("版本 ID"),
        description: str("最终描述，每行一条"),
        opId: str("重试时传同一个 opId"),
        expectedRev: REV,
      },
      required: ["versionId"],
    },
    argv: (a) => [
      "version",
      "submit",
      pos(a, "versionId"),
      ...opt("--description", s(a, "description")),
      ...opt("--op-id", s(a, "opId")),
      ...opt("--expected-rev", s(a, "expectedRev")),
      "--json",
    ],
  },
  {
    name: "withdraw_version",
    description: "协同项目：撤回定稿申请",
    inputSchema: { type: "object", properties: { versionId: str("版本 ID") }, required: ["versionId"] },
    argv: (a) => ["version", "withdraw", pos(a, "versionId"), "--json"],
  },
  {
    name: "review_version",
    description: "协同项目：查看待审核版本的内容、rev、冻结提交、索引检查与改动文件（只读；审核前先调它拿 rev）",
    inputSchema: { type: "object", properties: { versionId: str("版本 ID") }, required: ["versionId"] },
    argv: (a) => ["version", "review", pos(a, "versionId"), "--json"],
  },
  {
    name: "approve_version",
    description: "协同项目：审核通过并定稿（仅项目创建者）。先 review_version，再带 expectedRev 通过",
    inputSchema: {
      type: "object",
      properties: { versionId: str("版本 ID"), opId: str("重试时传同一个 opId"), expectedRev: REV },
      required: ["versionId"],
    },
    argv: (a) => [
      "version",
      "approve",
      pos(a, "versionId"),
      ...opt("--op-id", s(a, "opId")),
      ...opt("--expected-rev", s(a, "expectedRev")),
      "--json",
    ],
  },
  {
    name: "return_version",
    description: "协同项目：退回定稿申请（仅项目创建者）",
    inputSchema: {
      type: "object",
      properties: { versionId: str("版本 ID"), reason: str("退回原因"), expectedRev: REV },
      required: ["versionId", "reason"],
    },
    argv: (a) => [
      "version",
      "return",
      pos(a, "versionId"),
      ...opt("--reason", need(a, "reason")),
      ...opt("--expected-rev", s(a, "expectedRev")),
      "--json",
    ],
  },
  {
    name: "edit_version",
    description: "协同项目：修改草稿版本的名称、目标或描述（编号不可改；支持草稿推送后同步更新版本描述）",
    inputSchema: {
      type: "object",
      properties: {
        versionId: str("版本 ID"),
        name: str("新的版本名称"),
        goal: str("新的版本目标"),
        description: str("新的版本描述：每行一条，可带「新增: / 调整: / 修复:」，或 JSON 数组"),
        expectedRev: REV,
      },
      required: ["versionId"],
    },
    argv: (a) => [
      "version",
      "edit",
      pos(a, "versionId"),
      ...opt("--name", s(a, "name")),
      ...opt("--goal", s(a, "goal")),
      ...opt("--description", s(a, "description")),
      ...opt("--expected-rev", s(a, "expectedRev")),
      "--json",
    ],
  },
  {
    name: "index_check",
    description: "协同项目：按该版本当前可见提交在服务端预检 AGENTS.md 项目索引（申请定稿前建议先调用）",
    inputSchema: { type: "object", properties: { versionId: str("版本 ID") }, required: ["versionId"] },
    argv: (a) => ["version", "index-check", pos(a, "versionId"), "--json"],
  },
  {
    name: "preview_link",
    description: "协同项目：获取 1 小时在线预览地址（可用于直接打开 Demo 或验收）",
    inputSchema: {
      type: "object",
      properties: { versionId: str("版本 ID"), path: str("可选：仓内相对路径，如 index.html 或 demo/index.html") },
      required: ["versionId"],
    },
    argv: (a) => ["version", "preview-link", pos(a, "versionId"), ...optPos(a, "path"), "--json"],
  },
  {
    name: "abandon_version",
    description: "协同项目：放弃草稿或待审核版本（编号不可复用，可随时恢复；调用前须征得用户确认）",
    inputSchema: {
      type: "object",
      properties: { versionId: str("版本 ID"), expectedRev: REV },
      required: ["versionId"],
    },
    argv: (a) => ["version", "abandon", pos(a, "versionId"), ...opt("--expected-rev", s(a, "expectedRev")), "--yes", "--json"],
  },
  {
    name: "resume_version",
    description: "协同项目：恢复已放弃的版本为草稿",
    inputSchema: {
      type: "object",
      properties: { versionId: str("版本 ID"), expectedRev: REV },
      required: ["versionId"],
    },
    argv: (a) => ["version", "resume", pos(a, "versionId"), ...opt("--expected-rev", s(a, "expectedRev")), "--json"],
  },
  {
    name: "share_list",
    description: "查询分享链接：普通项目传方案 ID，协同项目传项目 ID（项目级）；在项目目录内可省略",
    inputSchema: { type: "object", properties: { target: str("方案 ID 或协同项目 ID"), dir: DIR } },
    argv: (a) => ["share", "list", ...optPos(a, "target"), "--json"],
  },
  {
    name: "share_create",
    description: "创建分享链接（默认无密码）：普通项目传方案 ID，协同项目传项目 ID",
    inputSchema: {
      type: "object",
      properties: { target: str("方案 ID 或协同项目 ID"), password: str("访问密码（6-200 字符）"), random: bool("生成 6 位数密码"), rotate: bool("先撤销已有链接"), dir: DIR },
    },
    argv: (a) => [
      "share",
      "create",
      ...optPos(a, "target"),
      ...opt("--password", s(a, "password")),
      ...(a.random === true ? ["--random"] : []),
      ...(a.rotate === true ? ["--rotate"] : []),
      "--json",
    ],
  },
  {
    name: "share_password",
    description: "原地设置、修改或移除已有分享链接的访问密码（不更换链接 URL）：set / random / remove 三选一",
    inputSchema: {
      type: "object",
      properties: {
        target: str("方案 ID 或协同项目 ID（在项目目录内可省略）"),
        set: str("设置或修改为指定密码（6-200 字符）"),
        random: bool("生成 6 位随机数字密码"),
        remove: bool("移除访问密码（改为无密码链接）"),
        dir: DIR,
      },
    },
    argv: (a) => [
      "share",
      "password",
      ...optPos(a, "target"),
      ...opt("--set", s(a, "set")),
      ...(a.random === true ? ["--random"] : []),
      ...(a.remove === true ? ["--remove"] : []),
      "--json",
    ],
  },
  {
    name: "share_revoke",
    description: "撤销分享链接",
    inputSchema: { type: "object", properties: { shareId: str("分享 ID") }, required: ["shareId"] },
    argv: (a) => ["share", "revoke", pos(a, "shareId"), "--json"],
  },
  {
    name: "member_list",
    description: "协同项目：查看项目成员列表（成员可读）",
    inputSchema: { type: "object", properties: { projectId: str("协同项目 ID") }, required: ["projectId"] },
    argv: (a) => ["member", "list", pos(a, "projectId"), "--json"],
  },
  {
    name: "member_candidates",
    description: "协同项目：列出可添加的站内账号候选（仅项目创建者）",
    inputSchema: { type: "object", properties: { projectId: str("协同项目 ID") }, required: ["projectId"] },
    argv: (a) => ["member", "candidates", pos(a, "projectId"), "--json"],
  },
  {
    name: "member_add",
    description: "协同项目：按用户名或用户 ID 添加项目成员（仅项目创建者）",
    inputSchema: {
      type: "object",
      properties: {
        projectId: str("协同项目 ID"),
        user: str("用户名或用户 ID"),
        role: str("member（默认）| admin"),
      },
      required: ["projectId", "user"],
    },
    argv: (a) => ["member", "add", pos(a, "projectId"), pos(a, "user"), ...opt("--role", s(a, "role")), "--json"],
  },
  {
    name: "member_set_role",
    description: "协同项目：修改成员角色为 admin 或 member（仅项目创建者）",
    inputSchema: {
      type: "object",
      properties: {
        projectId: str("协同项目 ID"),
        userId: str("成员用户 ID"),
        role: str("member | admin"),
      },
      required: ["projectId", "userId", "role"],
    },
    argv: (a) => ["member", "role", pos(a, "projectId"), pos(a, "userId"), pos(a, "role"), "--json"],
  },
  {
    name: "member_remove",
    description: "协同项目：移除项目成员（仅项目创建者；调用前须征得用户确认）",
    inputSchema: {
      type: "object",
      properties: { projectId: str("协同项目 ID"), userId: str("成员用户 ID") },
      required: ["projectId", "userId"],
    },
    argv: (a) => ["member", "remove", pos(a, "projectId"), pos(a, "userId"), "--yes", "--json"],
  },
];

/** 默认执行器：用当前 node 运行同一个 prd 程序。 */
export const execSelf: Exec = (args, cwd) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [resolve(process.argv[1] ?? "prd"), ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("close", (code) => done({ code: code ?? -1, stdout, stderr }));
    child.on("error", (e) => done({ code: -1, stdout, stderr: String(e) }));
  });

type RpcId = string | number | null;
type RpcRequest = { jsonrpc?: string; id?: RpcId; method?: string; params?: Record<string, unknown> };

function lastJsonLine(text: string): unknown {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]!);
    } catch {
      // 不是 JSON 行（进度信息）
    }
  }
  return null;
}

export async function callTool(name: string, args: Record<string, unknown>, exec: Exec, defaultCwd: string) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { content: [{ type: "text", text: `未知工具 ${name}` }], isError: true };
  // dir 先换成绝对路径：子进程就在该目录运行（.prdrc.json 等以它为准），push / pull 也把它作为位置参数
  const a: Record<string, unknown> = { ...(args ?? {}) };
  const dir = s(a, "dir");
  let argv: string[];
  try {
    if (dir !== undefined) a.dir = resolve(defaultCwd, checkPositional("dir", dir));
    argv = tool.argv(a);
  } catch (e) {
    if (e instanceof McpArgError) return { content: [{ type: "text", text: e.message }], isError: true };
    throw e;
  }
  // 子进程不能以不存在的目录为 cwd：push / pull 的目录交给 CLI 处理（与命令行一致），其余工具直接报参数错误
  let cwd = defaultCwd;
  if (dir !== undefined) {
    const abs = a.dir as string;
    if (existsSync(abs)) cwd = abs;
    else if (!tool.dirPositional) return { content: [{ type: "text", text: `目录不存在：${abs}` }], isError: true };
  }
  const r = await exec(argv, cwd);
  if (r.code === 0) {
    const data = lastJsonLine(r.stdout);
    return { content: [{ type: "text", text: data !== null ? JSON.stringify(data) : r.stdout.trim() }] };
  }
  const err = lastJsonLine(r.stderr) ?? lastJsonLine(r.stdout);
  return {
    content: [{ type: "text", text: err !== null ? JSON.stringify(err) : (r.stderr || r.stdout).trim() || `prd 退出码 ${r.code}` }],
    isError: true,
  };
}

export async function handleRpc(msg: RpcRequest, exec: Exec, cwd: string): Promise<object | null> {
  const id = msg.id ?? null;
  const isNotification = msg.id === undefined;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return isNotification ? null : err(-32600, "Invalid Request");
  switch (msg.method) {
    case "initialize": {
      const requested = msg.params?.protocolVersion;
      return ok({
        protocolVersion: typeof requested === "string" ? requested : MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const name = msg.params?.name;
      if (typeof name !== "string") return err(-32602, "params.name required");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      return ok(await callTool(name, args, exec, cwd));
    }
    default:
      return isNotification ? null : err(-32601, `Method not found: ${msg.method}`);
  }
}

export async function runMcpServer(io: { input: Readable; output: Writable; exec?: Exec; cwd?: string }): Promise<void> {
  const exec = io.exec ?? execSelf;
  const cwd = io.cwd ?? process.cwd();
  const write = (o: object) => io.output.write(`${JSON.stringify(o)}\n`);
  let buf = "";
  const pending: Promise<void>[] = [];
  const handleLine = async (line: string) => {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const batch = Array.isArray(msg) ? msg : [msg];
    const replies: object[] = [];
    for (const m of batch) {
      const r = await handleRpc((m ?? {}) as RpcRequest, exec, cwd).catch((e: unknown) => ({
        jsonrpc: "2.0",
        id: (m as RpcRequest)?.id ?? null,
        error: { code: -32603, message: String((e as Error)?.message ?? e) },
      }));
      if (r) replies.push(r);
    }
    if (Array.isArray(msg)) {
      if (replies.length) write(replies);
    } else if (replies[0]) write(replies[0]);
  };
  await new Promise<void>((done) => {
    io.input.setEncoding?.("utf8");
    io.input.on("data", (chunk: string | Buffer) => {
      buf += chunk.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        pending.push(handleLine(line));
      }
    });
    io.input.on("end", () => {
      if (buf.trim()) pending.push(handleLine(buf));
      void Promise.all(pending).then(() => done());
    });
  });
}
