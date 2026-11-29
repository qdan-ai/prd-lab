import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { isCollabEnabled } from "@prd-lab/core";
import { sniffContentType } from "@prd-lab/core/zip-utils";
import { COLLAB_RENDERER_NAMES, rendererPackageDir } from "./renderer";

/**
 * `/c-assets/renderers/<name>/<路径>`：协同项目 renderer 外壳的静态资源（设计 T7 / D13）。
 * 读取与 `/renderers/{name}/static` 同一份构建产物（renderer 包 dist/），只多 `Access-Control-Allow-Origin: *`：
 * 沙箱页面是不透明来源，带 crossorigin 的 module script、字体与样式都按跨源请求加载。
 * 不放行 HTML（外壳只由 `/c` 带沙箱头返回）与 source map；路径穿越一律拒绝。功能开关关闭时 404。
 */

const ALLOWED_EXTS = new Set(["js", "mjs", "css", "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "woff", "woff2", "ttf", "json"]);

const distDirCache = new Map<string, string>();

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "private, max-age=0, no-store",
    },
  });
}

export async function handleCollabAsset(name: string, segments: string[]): Promise<Response> {
  if (!isCollabEnabled()) return text(404, "Not Found");
  if (!COLLAB_RENDERER_NAMES.has(name)) return text(404, "renderer not found");
  const rel = segments.join("/");
  if (!rel || rel.length > 1024 || rel.split("/").includes("..") || rel.includes("\\") || rel.includes("\0") || rel.startsWith("/")) {
    return text(400, "invalid path");
  }
  const ext = (rel.split(".").pop() ?? "").toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) return text(403, "ext not allowed");

  let distDir = distDirCache.get(name);
  if (!distDir) {
    const pkg = rendererPackageDir(name);
    if (!pkg) return text(500, "renderer package not installed");
    distDir = resolve(pkg, "dist");
    distDirCache.set(name, distDir);
  }
  const filePath = resolve(distDir, rel);
  if (!filePath.startsWith(distDir + sep)) return text(403, "path escape");

  let buffer: Buffer;
  try {
    buffer = await readFile(filePath);
  } catch {
    return text(404, "asset not found");
  }
  const ab = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(ab).set(buffer);
  return new Response(ab, {
    status: 200,
    headers: {
      "Content-Type": sniffContentType(rel),
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      // Vite 产物带内容哈希，新版本自动换名
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
