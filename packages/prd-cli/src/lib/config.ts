import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * 构建期由 build.mjs define 注入（与 package.json version 同步）；
 * 源码/单测直跑时回退到常量。
 */
declare const __PRD_CLI_VERSION__: string | undefined;

export const CLI_VERSION: string =
  typeof __PRD_CLI_VERSION__ === "string" && __PRD_CLI_VERSION__ ? __PRD_CLI_VERSION__ : "2.0.0";

export interface BundleConfig {
  endpoint?: string;
  skillVersion?: string;
  cliVersion?: string;
}

export type EndpointSource = "env" | "bundle_config" | "default";

function normalizeHttpOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * 查找随 Skill / 一站式分发包同行的 `config.json`（先查脚本同目录，再查上一级目录）。
 * 先对 scriptPath 做 realpath，即使通过 ~/.local/bin/prd 软链调用也能找到原包里的 config.json。
 */
export function readBundleConfig(scriptPath = process.argv[1]): BundleConfig | null {
  if (!scriptPath) return null;
  let realScript: string;
  try {
    realScript = realpathSync(resolve(scriptPath));
  } catch {
    realScript = resolve(scriptPath);
  }
  const scriptDir = dirname(realScript);
  const candidates = [resolve(scriptDir, "config.json"), resolve(scriptDir, "..", "config.json")];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const endpoint = normalizeHttpOrigin(parsed.endpoint) ?? undefined;
      const skillVersion = typeof parsed.skillVersion === "string" && parsed.skillVersion.trim() ? parsed.skillVersion.trim() : undefined;
      const cliVersion = typeof parsed.cliVersion === "string" && parsed.cliVersion.trim() ? parsed.cliVersion.trim() : undefined;
      if (endpoint || skillVersion || cliVersion) {
        return { endpoint, skillVersion, cliVersion };
      }
    } catch {
      // ignore invalid config.json
    }
  }
  return null;
}

/**
 * 解析默认主站地址（优先级：PRD_ENDPOINT 环境变量 > Skill 包内 config.json > http://app.local）。
 */
export function resolveDefaultEndpoint(scriptPath = process.argv[1]): { endpoint: string; source: EndpointSource } {
  const fromEnv = normalizeHttpOrigin(process.env.PRD_ENDPOINT);
  if (fromEnv) return { endpoint: fromEnv, source: "env" };
  const fromBundle = readBundleConfig(scriptPath)?.endpoint;
  if (fromBundle) return { endpoint: fromBundle, source: "bundle_config" };
  return { endpoint: "http://app.local", source: "default" };
}
