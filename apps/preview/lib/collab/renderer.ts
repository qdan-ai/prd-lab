import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { RENDERERS } from "@prd-lab/core/renderers";
import type { ZipFile } from "@prd-lab/core/zip-utils";
import type { PreviewGateway } from "./gateway";

/**
 * 协同项目 `/c` 的 html-canvas renderer 外壳（设计 T7「入口」）：
 *   根目录 canvas.json 为 board 格式时，入口返回 renderer SPA；SPA 的静态资源走 `/c-assets/renderers/<name>/…`
 *   （同一份构建产物，带 ACAO *），画板数据走同一签名与同一提交下的 `/c/<签名>/<pid>/<oid>/…`。
 * 现有 `/p` 的 renderer-shell 与 `/renderers/{name}/static` 不改（D13），这里单独实现一份。
 * 格式识别与元数据计算仍用 renderer 包自己的 validateFiles / computeMetadata。
 */

export const COLLAB_ASSETS_PREFIX = "/c-assets/renderers";
/** 协同项目只套 html-canvas（pm-canvas 依赖同源 iframe 互访，沙箱下不能用，设计 D12）。 */
export const COLLAB_RENDERER_NAMES = new Set(["html-canvas"]);

const require = createRequire(import.meta.url);
const templateCache = new Map<string, string>();

export function collabAssetMount(name: string): string {
  return `${COLLAB_ASSETS_PREFIX}/${name}`;
}

/** renderer 包目录（dev/prod 双模式，与 /p 的定位方式相同）。 */
export function rendererPackageDir(name: string): string | null {
  try {
    const dir = dirname(require.resolve(`@prd-lab/renderer-${name}/package.json`));
    if (existsSync(dir)) return dir;
  } catch {
    // 落到 fallback
  }
  const fallback = resolve(process.cwd(), "node_modules", `@prd-lab/renderer-${name}`);
  return existsSync(fallback) ? fallback : null;
}

function placeholder(relPath: string, buffer: Buffer = Buffer.alloc(0)): ZipFile {
  return { relPath, buffer, sizeBytes: buffer.byteLength, contentType: "application/octet-stream", sha256: "" };
}

/**
 * 根目录 canvas.json 是 html-canvas 能打开的画板时，返回外壳需要的元数据；否则 null。
 * 只读根目录列表、canvas.json，以及存在时的 docs/ blocks/ styles/ 目录列表。
 */
export async function detectBoard(
  gw: PreviewGateway,
  pid: string,
  oid: string,
): Promise<{ rendererName: string; rendererMetadata: unknown } | null> {
  const spec = RENDERERS["html-canvas"];
  if (!spec) return null;
  const root = await gw.tree(pid, oid, "");
  if (!root.entries.some((e) => e.type === "blob" && e.name === "canvas.json")) return null;
  const canvas = placeholder("canvas.json", await gw.blob(pid, oid, "canvas.json"));
  if (spec.validateFiles([canvas]) !== null) return null;
  const files: ZipFile[] = [canvas];
  for (const dir of ["docs", "blocks", "styles"]) {
    if (!root.entries.some((e) => e.type === "tree" && e.name === dir)) continue;
    const listing = await gw.tree(pid, oid, dir);
    for (const e of listing.entries) if (e.type === "blob") files.push(placeholder(e.path));
  }
  return {
    rendererName: spec.name,
    rendererMetadata: { schemaVersion: spec.configVersion, __computed: spec.computeMetadata(files) },
  };
}

async function loadTemplate(name: string): Promise<string> {
  const cached = templateCache.get(name);
  if (cached) return cached;
  const spec = RENDERERS[name];
  const dir = rendererPackageDir(name);
  if (!spec || !dir) throw new Error(`collab renderer ${name} package not installed`);
  const html = await readFile(join(dir, spec.spaEntryHtml), "utf-8");
  if (!/<\/head>/i.test(html)) throw new Error(`collab renderer ${name}: SPA template missing </head>`);
  // Vite base:'./' 产出 ./assets/…，统一改到 /c-assets 下
  const rewritten = html.replace(/(\s(?:src|href)=["'])\.\//g, `$1${collabAssetMount(name)}/`);
  templateCache.set(name, rewritten);
  return rewritten;
}

function jsonForInline(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/** 外壳 HTML：注入 `window.__PRD_LAB_RENDERER_CONFIG__`（与 /p 同一契约），dataBaseUrl 指向本签名本提交。 */
export async function renderCollabShell(args: {
  rendererName: string;
  rendererMetadata: unknown;
  dataBaseUrl: string;
  oid: string;
}): Promise<string> {
  const spec = RENDERERS[args.rendererName]!;
  const template = await loadTemplate(args.rendererName);
  const config = {
    schemaVersion: spec.configVersion,
    snapshotId: args.oid,
    dataBaseUrl: args.dataBaseUrl,
    entryHtmlPath: "index.html",
    rendererMetadata: args.rendererMetadata,
  };
  return template.replace(/<\/head>/i, `<script>window.__PRD_LAB_RENDERER_CONFIG__ = ${jsonForInline(config)};</script></head>`);
}
