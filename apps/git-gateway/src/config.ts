import { fileURLToPath } from "node:url";
import path from "node:path";
import { COLLAB_PUSH_LIMIT_DEFAULTS } from "@prd-lab/core";

/**
 * gateway 运行配置。生产只从环境变量读取（见 main.ts）；测试直接构造。
 *
 * 环境变量：PORT、GIT_DATA_DIR、COLLAB_INTERNAL_SECRET、DATABASE_URL、AUTH_SECRET（令牌 pepper，由 core 的 hashApiToken 读取）。
 * 可选：COLLAB_GW_HOST、COLLAB_GW_LOCK_TIMEOUT_MS、COLLAB_GW_MAX_PUSH_BYTES、COLLAB_GW_REQUEST_TIMEOUT_MS、
 *       COLLAB_GW_RECOVER_INTERVAL_MS、COLLAB_GW_HOOKS_DIR。
 */
export type GatewayConfig = {
  port: number;
  host: string;
  /** 裸库根目录：<gitDataDir>/<projectId>.git */
  gitDataDir: string;
  internalSecret: string;
  /** 镜像内只读钩子目录（含 pre-receive） */
  hooksDir: string;
  /** 项目互斥锁等待上限；超时返回 repo_busy */
  lockTimeoutMs: number;
  /** 单次推送请求体上限（字节） */
  maxPushBytes: number;
  /** 整个请求（含请求体）读取超时 */
  requestTimeoutMs: number;
  /** 定期恢复间隔；0 = 不定期执行（启动时仍执行一次） */
  recoverIntervalMs: number;
};

export const DEFAULT_HOOKS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../hooks");

function int(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
  return n;
}

export function configFromEnv(): GatewayConfig {
  const gitDataDir = process.env.GIT_DATA_DIR;
  if (!gitDataDir) throw new Error("GIT_DATA_DIR is required");
  const internalSecret = process.env.COLLAB_INTERNAL_SECRET;
  if (!internalSecret) throw new Error("COLLAB_INTERNAL_SECRET is required");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  if (!process.env.AUTH_SECRET) throw new Error("AUTH_SECRET is required (api token pepper)");
  return {
    port: int("PORT", 3100),
    host: process.env.COLLAB_GW_HOST || "0.0.0.0",
    gitDataDir: path.resolve(gitDataDir),
    internalSecret,
    hooksDir: path.resolve(process.env.COLLAB_GW_HOOKS_DIR || DEFAULT_HOOKS_DIR),
    lockTimeoutMs: int("COLLAB_GW_LOCK_TIMEOUT_MS", 30_000),
    maxPushBytes: int("COLLAB_GW_MAX_PUSH_BYTES", COLLAB_PUSH_LIMIT_DEFAULTS.maxPushBytes),
    requestTimeoutMs: int("COLLAB_GW_REQUEST_TIMEOUT_MS", COLLAB_PUSH_LIMIT_DEFAULTS.requestTimeoutMs),
    recoverIntervalMs: int("COLLAB_GW_RECOVER_INTERVAL_MS", 60_000),
  };
}
