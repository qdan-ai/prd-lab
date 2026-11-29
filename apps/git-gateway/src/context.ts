import path from "node:path";
import { isUuid } from "@prd-lab/core";
import type { GatewayConfig } from "./config";
import { GatewayFail, MSG } from "./errors";
import type { Git } from "./git";
import { LockTimeoutError, type ProjectLocks } from "./lock";

/**
 * 故障注入点（仅测试）：定稿事务第 1/2、3/4、prepare/commit、4/5 步之间（设计 AC-10）。
 * 生产路径默认关闭：只有 main.ts 在 COLLAB_GW_TEST_FAULTS=1 时才会从环境变量读取 crashAt；createGateway 的调用方
 * （测试）也可以直接传 TestHooks。未设置时 fault() 什么都不做。
 */
export type FaultPoint = "after-attempt" | "after-mktag" | "after-prepare" | "after-commit";

export type TestHooks = {
  /** 到达该点时 SIGKILL 本进程（after-prepare 时先 SIGKILL update-ref 子进程以留下 *.lock）。只用于子进程模式的测试。 */
  crashAt?: FaultPoint;
  /** 定稿第 5 步（写库）抛错，模拟数据库失败；attempt 停在 executing，交给恢复。 */
  failStep5?: boolean;
  /** 推送在 pre-receive 回调取到项目锁之后调用（竞态注入：在这里挂起推送）。 */
  onPushLocked?: (projectId: string) => Promise<void>;
};

export type Ctx = {
  config: GatewayConfig;
  git: Git;
  locks: ProjectLocks;
  hooks: TestHooks;
  /** 本进程随机生成的钩子回调密钥（只经环境变量交给本进程派生的 pre-receive） */
  hookSecret: string;
  /** 钩子回调地址（监听后确定端口） */
  hookUrl: string;
};

export function repoDir(ctx: Ctx, projectId: string): string {
  if (!isUuid(projectId)) throw new GatewayFail("not_found", "项目不存在");
  return path.join(ctx.config.gitDataDir, `${projectId}.git`);
}

export function fault(ctx: Ctx, point: FaultPoint, beforeCrash?: () => void): void {
  if (ctx.hooks.crashAt !== point) return;
  beforeCrash?.();
  process.kill(process.pid, "SIGKILL");
}

/** 在项目锁内执行；等待超时转成 repo_busy。 */
export async function inProjectLock<T>(ctx: Ctx, projectId: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await ctx.locks.withLock(projectId, ctx.config.lockTimeoutMs, fn);
  } catch (e) {
    if (e instanceof LockTimeoutError) throw new GatewayFail("repo_busy", MSG.repoBusy);
    throw e;
  }
}
