import { spawn, type ChildProcess } from "node:child_process";
import { OID_RE } from "@prd-lab/core";

/**
 * 系统 git 的薄封装。所有参数都以数组传入（不经 shell），请求头、URL 不拼进命令行。
 * 环境从零构造：不读宿主的系统/全局配置（GIT_CONFIG_NOSYSTEM、GIT_CONFIG_GLOBAL=/dev/null、独立 HOME）。
 */

export type GitResult = { code: number; stdout: Buffer; stderr: string };

export class GitError extends Error {
  constructor(
    readonly args: string[],
    readonly code: number,
    readonly stderr: string,
  ) {
    super(`git ${args.join(" ")} exited ${code}: ${stderr.trim()}`);
  }
}

export function baseGitEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };
}

export class Git {
  constructor(private readonly home: string) {}

  env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { ...baseGitEnv(this.home), ...extra };
  }

  spawn(gitDir: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): ChildProcess {
    return spawn("git", ["--git-dir", gitDir, ...args], { env: this.env(extraEnv), stdio: ["pipe", "pipe", "pipe"] });
  }

  /** 运行并收集输出；不因非零退出码抛错（由调用方判断）。 */
  run(gitDir: string, args: string[], opts: { input?: string | Buffer; env?: NodeJS.ProcessEnv } = {}): Promise<GitResult> {
    return new Promise((resolve, reject) => {
      const child = this.spawn(gitDir, args, opts.env);
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout!.on("data", (c: Buffer) => out.push(c));
      child.stderr!.on("data", (c: Buffer) => err.push(c));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8") }));
      child.stdin!.on("error", () => {});
      child.stdin!.end(opts.input ?? "");
    });
  }

  /** 运行，非零退出码抛 GitError；返回 stdout 文本（去尾换行）。 */
  async ok(gitDir: string, args: string[], opts: { input?: string | Buffer; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
    const r = await this.run(gitDir, args, opts);
    if (r.code !== 0) throw new GitError(args, r.code, r.stderr);
    return r.stdout.toString("utf8").replace(/\n$/, "");
  }

  /** 引用当前值（不剥离标签）；不存在返回 null。 */
  async revParse(gitDir: string, ref: string): Promise<string | null> {
    const r = await this.run(gitDir, ["rev-parse", "--verify", "-q", ref]);
    if (r.code !== 0) return null;
    return r.stdout.toString("utf8").trim();
  }

  /** 对象类型；不存在返回 null。oid 必须是 40 位十六进制。 */
  async objectType(gitDir: string, oid: string): Promise<string | null> {
    if (!OID_RE.test(oid)) return null;
    const r = await this.run(gitDir, ["cat-file", "-t", oid]);
    return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
  }

  async isCommit(gitDir: string, oid: string): Promise<boolean> {
    return (await this.objectType(gitDir, oid)) === "commit";
  }

  /** ancestor 是否为 descendant 的祖先（含相等）。 */
  async isAncestor(gitDir: string, ancestor: string, descendant: string): Promise<boolean> {
    const r = await this.run(gitDir, ["merge-base", "--is-ancestor", ancestor, descendant]);
    if (r.code === 0) return true;
    if (r.code === 1) return false;
    throw new GitError(["merge-base", "--is-ancestor", ancestor, descendant], r.code, r.stderr);
  }

  /** 提交里全部路径（文件与目录），精确大小写。 */
  async listPaths(gitDir: string, commit: string): Promise<Set<string>> {
    const r = await this.run(gitDir, ["ls-tree", "-r", "-t", "-z", "--name-only", commit]);
    if (r.code !== 0) throw new GitError(["ls-tree", commit], r.code, r.stderr);
    return new Set(r.stdout.toString("utf8").split("\0").filter(Boolean));
  }

  /** 读取提交里某文件；不存在或不是文件返回 null。 */
  async readFile(gitDir: string, commit: string, filePath: string): Promise<Buffer | null> {
    const spec = `${commit}:${filePath}`;
    const t = await this.run(gitDir, ["cat-file", "-t", spec]);
    if (t.code !== 0 || t.stdout.toString("utf8").trim() !== "blob") return null;
    const r = await this.run(gitDir, ["cat-file", "blob", spec]);
    return r.code === 0 ? r.stdout : null;
  }
}
