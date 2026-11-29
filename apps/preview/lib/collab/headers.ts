/**
 * 协同项目预览 `/c` 的响应头（设计 T7 / D12 方案 B）。所有 `/c` 响应一律带，不只 HTML：
 *   - CSP sandbox（不含 allow-same-origin）：页面成为不透明来源，存储、广播、窗口、Cookie、跨路径读取都被浏览器挡住；
 *   - nosniff：资源按声明的类型解释；
 *   - ACAO *：沙箱页面是不透明来源，读本项目资源（fetch、ES module、字体）属于跨源请求；
 *   - no-referrer：签名在路径里，不随 Referer 带给外站；
 *   - 短缓存且 private，不用 immutable（撤销分享、移除成员后缓存尽快失效）。
 * 预览站对 `/c` 不发任何 Cookie。
 */

export const COLLAB_SANDBOX_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/** 成功内容的缓存时长（秒）。 */
export const COLLAB_CACHE_SECONDS = 60;

export const COLLAB_CACHE_OK = `private, max-age=${COLLAB_CACHE_SECONDS}`;
/** 错误、重定向：不缓存（同为 private、max-age 极短）。 */
export const COLLAB_CACHE_NONE = "private, max-age=0, no-store";

export function collabHeaders(extra: Record<string, string> = {}, ok = true): Headers {
  const h = new Headers({
    "Content-Security-Policy": COLLAB_SANDBOX_CSP,
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": ok ? COLLAB_CACHE_OK : COLLAB_CACHE_NONE,
  });
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return h;
}

export function collabText(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: collabHeaders({ "Content-Type": "text/plain; charset=utf-8", ...extra }, false),
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** 文档导航时的友好错误页（不含脚本）。 */
export function collabHtml(status: number, title: string, message: string): Response {
  const body = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:system-ui,sans-serif;padding:40px;color:#333"><h1 style="font-size:20px">${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`;
  return new Response(body, {
    status,
    headers: collabHeaders({ "Content-Type": "text/html; charset=utf-8" }, false),
  });
}

export function collabRedirect(location: string): Response {
  return new Response(null, { status: 302, headers: collabHeaders({ Location: location }, false) });
}
