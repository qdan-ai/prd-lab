import {
  COLLAB_PREVIEW_REFRESH_PATH,
  isCollabEnabled,
  parseCollabPreviewPath,
  verifyCollabPreviewSig,
  type CollabPreviewPayload,
  type TreeEntry,
} from "@prd-lab/core";
import { hasParentSegment } from "@prd-lab/core/repo";
import { sniffContentType } from "@prd-lab/core/zip-utils";
import { collabSubjectAllowed } from "./access";
import { PreviewGatewayError, previewGateway, type PreviewGateway } from "./gateway";
import { collabHeaders, collabHtml, collabRedirect, collabText } from "./headers";
import { detectBoard, renderCollabShell } from "./renderer";

/**
 * GET /c/<签名>/<pid>/<oid>/<路径>：协同项目预览（设计 T7 / D12 方案 B）。
 *
 * 每次请求：签名与过期 → 主体当前权限（用户仍可读 / 分享未撤销且 pv 一致）→ 经 gateway 读该提交的文件。
 * 同一页面及其资源固定在同一提交号与同一签名下（相对路径自然落在同一前缀）。
 *
 * 入口（路径为空）：根目录 canvas.json 为 board 格式 → html-canvas 外壳（数据地址是绝对路径）；
 * 否则按目录打开。目录（以 / 结尾或 gateway 说它是目录）：有 index.html → 302 到它；没有 → 目录列表页。
 *
 * 签名过期：文档导航 302 到签名里 origin 的续期端点（站内 `/api/collab/v1/preview-refresh?next=`；
 * 访客 `/share/<shareId>/preview-refresh?cpid=<pid>&next=`）；其余请求 401，刷新页面即续期（不做滑动续期）。
 * 功能开关关闭时一律 404。不发任何 Cookie。
 */

export type CollabPreviewDeps = { gateway: PreviewGateway };

const EXTRA_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  xml: "application/xml; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  wasm: "application/wasm",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  otf: "font/otf",
};

export function collabContentType(relPath: string): string {
  const sniffed = sniffContentType(relPath);
  if (sniffed !== "application/octet-stream") return sniffed;
  const ext = relPath.split(".").pop()?.toLowerCase() ?? "";
  return EXTRA_TYPES[ext] ?? sniffed;
}

function isDocumentNavigation(request: Request): boolean {
  const dest = request.headers.get("sec-fetch-dest");
  return dest === "document" || dest === "iframe" || (request.headers.get("accept") ?? "").includes("text/html");
}

/** 过期续期地址：origin 只取签名保护的载荷，不接受请求参数（防开放重定向）。 */
export function collabRefreshUrl(payload: CollabPreviewPayload, pathWithQuery: string): string | null {
  let origin: string;
  try {
    const u = new URL(payload.origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    origin = u.origin;
  } catch {
    return null;
  }
  const next = encodeURIComponent(pathWithQuery);
  if (payload.sub.kind === "user") return `${origin}${COLLAB_PREVIEW_REFRESH_PATH}?next=${next}`;
  if (payload.sub.kind === "share") {
    return `${origin}/share/${encodeURIComponent(payload.sub.shareId)}/preview-refresh?cpid=${payload.pid}&next=${next}`;
  }
  return null;
}

/** 路径部分 → 仓库内相对路径；不合规返回 null。保留结尾的 /（目录）。 */
function relPathOf(rest: string): string | null {
  const raw = rest.replace(/^\/+/, "");
  let rel: string;
  try {
    rel = raw
      .split("/")
      .map((s) => decodeURIComponent(s))
      .join("/");
  } catch {
    return null;
  }
  if (
    rel.length > 1024 ||
    hasParentSegment(rel) ||
    rel.includes("\\") ||
    rel.includes("//") ||
    // eslint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(rel)
  ) {
    return null;
  }
  return rel;
}

function gatewayFailure(e: unknown, doc: boolean): Response {
  if (!(e instanceof PreviewGatewayError)) throw e;
  if (e.status === 404) return doc ? collabHtml(404, "文件不存在", "这个版本里没有该文件。") : collabText(404, "file not found");
  if (e.status === 400) return collabText(400, "invalid path");
  return doc
    ? collabHtml(503, "预览暂时不可用", "协同服务暂时不可用，请稍后刷新。")
    : collabText(503, "collab service unavailable");
}

function fileResponse(rel: string, data: Buffer, method: string): Response {
  const ab = new ArrayBuffer(data.byteLength);
  new Uint8Array(ab).set(data);
  return new Response(method === "HEAD" ? null : ab, {
    status: 200,
    headers: collabHeaders({ "Content-Type": collabContentType(rel), "Content-Length": String(data.byteLength) }),
  });
}

export async function handleCollabPreview(
  request: Request,
  deps: CollabPreviewDeps = { gateway: previewGateway },
): Promise<Response> {
  if (!isCollabEnabled()) return collabText(404, "Not Found");
  if (request.method !== "GET" && request.method !== "HEAD") return collabText(405, "method not allowed", { Allow: "GET, HEAD" });

  const url = new URL(request.url);
  const parsed = parseCollabPreviewPath(url.pathname);
  if (!parsed) return collabText(404, "Not Found");
  const doc = isDocumentNavigation(request);

  const verified = verifyCollabPreviewSig(parsed.sig, { pid: parsed.pid, oid: parsed.oid });
  if (!verified.ok) {
    if (verified.reason === "expired") {
      const location = doc ? collabRefreshUrl(verified.payload, `${url.pathname}${url.search}`) : null;
      if (location) return collabRedirect(location);
      return doc
        ? collabHtml(401, "预览链接已过期", "请回到 PRD-Lab 重新打开预览。")
        : collabText(401, "signature expired", { "X-Token-Expired": "1" });
    }
    return doc ? collabHtml(401, "预览链接无效", "请回到 PRD-Lab 重新打开预览。") : collabText(401, `signature invalid: ${verified.reason}`);
  }

  if (!(await collabSubjectAllowed(parsed.pid, verified.payload.sub))) {
    return doc ? collabHtml(404, "无法访问预览", "链接已失效或你已没有访问权限。") : collabText(404, "not found");
  }

  const { pid, oid } = parsed;
  const rel = relPathOf(parsed.rest);
  if (rel === null) return collabText(400, "invalid path");
  const gw = deps.gateway;
  const prefix = `/c/${parsed.sig}/${pid}/${oid}/`;
  // 目录 → 302 到其中的 index.html（显式文件地址）：Next 默认去掉路径结尾的 /，
  // 不能靠「目录地址 + 相对路径」，跳到具体文件后页面里的相对路径才落在同一提交前缀下。
  const toIndex = (dir: string) =>
    collabRedirect(`${prefix}${dir ? `${dir.replace(/\/+$/, "").split("/").map(encodeURIComponent).join("/")}/` : ""}index.html${url.search}`);

  // 目录：有 index.html → 302 到它；没有 → 预览站生成的目录列表页（可信 HTML，无脚本）
  const openDir = async (dir: string): Promise<Response> => {
    const tree = await gw.tree(pid, oid, dir);
    if (tree.entries.some((e) => e.type === "blob" && e.name === "index.html")) return toIndex(dir);
    return listingResponse(prefix, dir, tree.entries, request.method);
  };

  try {
    if (rel === "") {
      const board = await detectBoard(gw, pid, oid);
      if (!board) return await openDir("");
      const html = await renderCollabShell({ ...board, oid, dataBaseUrl: prefix });
      return new Response(request.method === "HEAD" ? null : html, {
        status: 200,
        headers: collabHeaders({ "Content-Type": "text/html; charset=utf-8" }),
      });
    }
    if (rel.endsWith("/")) return await openDir(rel.replace(/\/+$/, ""));
    try {
      return fileResponse(rel, await gw.blob(pid, oid, rel), request.method);
    } catch (e) {
      // 不是文件：是目录就按目录打开
      if (e instanceof PreviewGatewayError && e.status === 404 && (await isDirectory(gw, pid, oid, rel))) return await openDir(rel);
      throw e;
    }
  } catch (e) {
    return gatewayFailure(e, doc);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function encodePath(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}

/**
 * 目录列表页：服务端生成，文件名全部转义；链接用相对路径，靠 `<base>` 固定到本目录（Next 会去掉地址结尾的 /，
 * 不能依赖当前地址推算相对路径）。同样带全部沙箱响应头。
 */
export function renderListing(prefix: string, dir: string, entries: TreeEntry[]): string {
  const base = `${prefix}${dir ? `${encodePath(dir)}/` : ""}`;
  const sorted = [...entries].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "tree" ? -1 : 1));
  const items = sorted.map((e) => {
    const href = `${encodeURIComponent(e.name)}${e.type === "tree" ? "/" : ""}`;
    const label = `${e.name}${e.type === "tree" ? "/" : ""}`;
    const size = e.type === "blob" && e.size !== null ? `<span class="size">${formatSize(e.size)}</span>` : "";
    return `<li class="${e.type === "tree" ? "dir" : "file"}"><a href="${escapeHtml(href)}">${escapeHtml(label)}</a>${size}</li>`;
  });
  // 空目录也显示「（空目录）」（子目录时排在「../」之后；回归 L-1）
  if (sorted.length === 0) items.push(`<li class="empty">（空目录）</li>`);
  if (dir) items.unshift(`<li class="up"><a href="../">../</a></li>`);
  const title = dir ? `/${dir}/` : "/";
  return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base href="${escapeHtml(base)}"><title>${escapeHtml(title)} · 文件列表</title><style>${LISTING_CSS}</style></head><body><main><p class="eyebrow">PRD-Lab · 文件列表</p><h1>${escapeHtml(title)}</h1><p class="hint">这个目录没有 index.html，下面是其中的文件。</p><ul>${items.join("")}</ul></main></body></html>`;
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// 与主站同一套字体与灰阶（apps/main/app/globals.css 的 ink 令牌）；图标是内联 SVG（沙箱页不能引用外部资源）
const ICON = (d: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='#808080' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>${d}</svg>`)}")`;
const LISTING_CSS = [
  `:root{--ink-50:oklch(.985 0 0);--ink-100:oklch(.96 0 0);--ink-150:oklch(.94 0 0);--ink-200:oklch(.91 0 0);--ink-400:oklch(.69 0 0);--ink-500:oklch(.55 0 0);--ink-900:oklch(.13 0 0)}`,
  `*{box-sizing:border-box}`,
  `body{margin:0;background:var(--ink-50);color:var(--ink-900);font:14px/1.5 ui-sans-serif,-apple-system,BlinkMacSystemFont,"SF Pro SC","PingFang SC","Microsoft YaHei","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}`,
  `main{max-width:720px;margin:0 auto;padding:40px 20px}`,
  `.eyebrow{margin:0 0 6px;font-size:12px;color:var(--ink-500)}`,
  `h1{margin:0;font:600 18px/1.4 ui-monospace,"JetBrains Mono","SF Mono",Menlo,Consolas,monospace;word-break:break-all}`,
  `.hint{margin:6px 0 20px;font-size:13px;color:var(--ink-500)}`,
  `ul{list-style:none;margin:0;padding:0;background:#fff;border:1px solid var(--ink-200);border-radius:10px;overflow:hidden}`,
  `li{display:flex;align-items:center;border-bottom:1px solid var(--ink-150)}`,
  `li:last-child{border-bottom:0}`,
  `li:hover{background:var(--ink-50)}`,
  `a{flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:10px 16px;color:var(--ink-900);text-decoration:none;font:13px/1.5 ui-monospace,"JetBrains Mono","SF Mono",Menlo,Consolas,monospace;word-break:break-all}`,
  `a:focus-visible{outline:2px solid var(--ink-900);outline-offset:-2px}`,
  `a::before{content:"";flex:none;width:14px;height:14px;background:no-repeat center/14px}`,
  `.dir a::before{background-image:${ICON("<path d='M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'/>")}}`,
  `.file a::before{background-image:${ICON("<path d='M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'/><path d='M14 2v4a2 2 0 0 0 2 2h4'/>")}}`,
  `.up a::before{background-image:${ICON("<path d='m15 18-6-6 6-6'/>")}}`,
  `.up a{color:var(--ink-500)}`,
  `.size{flex:none;padding-right:16px;font-size:12px;color:var(--ink-500);font-variant-numeric:tabular-nums}`,
  `.empty{padding:24px 16px;justify-content:center;font-size:13px;color:var(--ink-500)}`,
].join("");

function listingResponse(prefix: string, dir: string, entries: TreeEntry[], method: string): Response {
  return new Response(method === "HEAD" ? null : renderListing(prefix, dir, entries), {
    status: 200,
    headers: collabHeaders({ "Content-Type": "text/html; charset=utf-8" }),
  });
}

async function isDirectory(gw: PreviewGateway, pid: string, oid: string, rel: string): Promise<boolean> {
  try {
    await gw.tree(pid, oid, rel);
    return true;
  } catch {
    return false;
  }
}
