import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * 协同项目用的最小 git 封装（设计 T8）：参数数组直接交给 git，不经 shell；网络命令关闭终端提示，
 * 凭证经 `prd auth git-credential` 从 ~/.prdrc 取令牌，不写进远端地址或明文文件。
 */

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly result: GitResult,
  ) {
    super(message);
    this.name = "GitError";
  }
}

export function git(cwd: string, args: string[], opts: { input?: string; env?: Record<string, string> } = {}): GitResult {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    input: opts.input,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(opts.env ?? {}) },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) {
    const missing = (r.error as NodeJS.ErrnoException).code === "ENOENT";
    throw new GitError(missing ? "没有找到 git 命令：协同项目需要先安装 Git" : r.error.message, {
      code: -1,
      stdout: "",
      stderr: String(r.error),
    });
  }
  return { code: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export function gitOk(cwd: string, args: string[], opts: { input?: string; env?: Record<string, string> } = {}): string {
  const r = git(cwd, args, opts);
  if (r.code !== 0) throw new GitError(`git ${args[0]} 失败：${(r.stderr || r.stdout).trim()}`, r);
  return r.stdout;
}

export function gitAvailable(): boolean {
  try {
    return git(process.cwd(), ["--version"]).code === 0;
  } catch {
    return false;
  }
}

export function gitVersion(): string | null {
  try {
    const r = git(process.cwd(), ["--version"]);
    return r.code === 0 ? r.stdout.trim() : null;
  } catch {
    return null;
  }
}

/** 读取指定目录生效的 Git 提交身份（优先仓库本地配置，回退全局配置）。 */
export function gitIdentity(cwd: string): { name: string | null; email: string | null } {
  try {
    const dir = existsSync(cwd) ? cwd : process.cwd();
    const n = git(dir, ["config", "--get", "user.name"]);
    const e = git(dir, ["config", "--get", "user.email"]);
    return {
      name: n.code === 0 && n.stdout.trim() ? n.stdout.trim() : null,
      email: e.code === 0 && e.stdout.trim() ? e.stdout.trim() : null,
    };
  } catch {
    return { name: null, email: null };
  }
}

/** cwd 是否位于某个 Git 工作区内（返回工作区根目录）。 */
export function repoRoot(cwd: string): string | null {
  if (!existsSync(cwd)) return null;
  const r = git(cwd, ["rev-parse", "--show-toplevel"]);
  return r.code === 0 ? r.stdout.trim() : null;
}

export function headOid(cwd: string): string | null {
  const r = git(cwd, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
  return r.code === 0 ? r.stdout.trim() : null;
}

export function revParse(cwd: string, ref: string): string | null {
  const r = git(cwd, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
  return r.code === 0 ? r.stdout.trim() : null;
}

export function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  return git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]).code === 0;
}

/** 该提交是否是一条历史的唯一提交（平台初始提交：无父提交）。 */
export function isRootOnly(cwd: string, oid: string): boolean {
  const r = git(cwd, ["rev-list", "--count", oid]);
  return r.code === 0 && r.stdout.trim() === "1";
}

export function isDirty(cwd: string): boolean {
  return gitOk(cwd, ["status", "--porcelain"]).trim().length > 0;
}

export function remoteUrl(cwd: string, remote: string): string | null {
  const r = git(cwd, ["remote", "get-url", remote]);
  return r.code === 0 ? r.stdout.trim() : null;
}

export function listRemotes(cwd: string): string[] {
  return gitOk(cwd, ["remote"]).split("\n").map((s) => s.trim()).filter(Boolean);
}

/** 本地排除 .prdrc.json（写 .git/info/exclude，不改仓库内容）。 */
export function excludeLocally(cwd: string, pattern: string): void {
  const gitDir = gitOk(cwd, ["rev-parse", "--git-dir"]).trim();
  const file = resolve(cwd, gitDir, "info", "exclude");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (current.split("\n").some((l) => l.trim() === pattern)) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}${pattern}\n`);
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** 供 git 调用的凭证助手命令：当前 node + 当前 prd 程序，避免依赖 PATH。 */
export function credentialHelperCommand(): string {
  const script = resolve(process.argv[1] ?? "prd");
  return `!${shellQuote(process.execPath)} ${shellQuote(script)} auth git-credential`;
}

/** 网络命令附带的一次性凭证配置：清空其他助手（避免令牌被系统钥匙串保存），只用 prd。 */
export function credentialArgs(origin: string): string[] {
  return ["-c", `credential.${origin}.helper=`, "-c", `credential.${origin}.helper=${credentialHelperCommand()}`];
}

/** 把凭证助手写进本仓库配置，用户自己跑 git pull / push 也能取到令牌（设计 T8）。 */
export function configureCredentialHelper(cwd: string, origin: string): void {
  const key = `credential.${origin}.helper`;
  git(cwd, ["config", "--local", "--unset-all", key]);
  gitOk(cwd, ["config", "--local", "--add", key, ""]);
  gitOk(cwd, ["config", "--local", "--add", key, credentialHelperCommand()]);
}
