import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 协同项目的工作目录配置：同一个 `.prdrc.json`，只追加字段（设计 D13）。
 *
 * 协同项目的 rc 故意不写旧字段 `projectName` / `versionName`：老版本 CLI 读到这样的文件会当作「没有配置」，
 * 不会按名字去建一个同名的普通项目再上传。
 */
export interface CollabRc {
  kind: "collab";
  projectId: string;
  /** 项目名（只用于显示） */
  collabProject?: string;
  /** 当前版本（P4：多个草稿时选过一次就记住） */
  versionId?: string;
  versionNumber?: string;
  /** 本仓库里指向 PRD-Lab 的 Git 远端名 */
  gitRemote?: string;
  endpoint?: string;
}

const FILE = ".prdrc.json";

function readRaw(cwd: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(resolve(cwd, FILE), "utf8")) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function readCollabRc(cwd: string): CollabRc | null {
  const raw = readRaw(cwd);
  if (!raw || raw.kind !== "collab" || typeof raw.projectId !== "string") return null;
  const str = (k: string) => (typeof raw[k] === "string" && raw[k] ? (raw[k] as string) : undefined);
  return {
    kind: "collab",
    projectId: raw.projectId,
    collabProject: str("collabProject"),
    versionId: str("versionId"),
    versionNumber: str("versionNumber"),
    gitRemote: str("gitRemote"),
    endpoint: str("endpoint"),
  };
}

/** 目录里是否已有任何 .prdrc.json（旧项目或协同项目）。 */
export function hasAnyProjectRc(cwd: string): boolean {
  return readRaw(cwd) !== null;
}

/** 合并写入：保留文件里已有的其他字段。 */
export function writeCollabRc(cwd: string, rc: CollabRc): void {
  const merged: Record<string, unknown> = { ...(readRaw(cwd) ?? {}), ...rc };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  writeFileSync(resolve(cwd, FILE), JSON.stringify(merged, null, 2) + "\n");
}
