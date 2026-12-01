/**
 * 授权页 `app` 参数（2026-12-01）：G-canvas、PM Studio 等工具传自己的名字，授权页按工具显示；
 * 不传 = `prd` 命令行，页面与令牌名保持原样。
 *
 * app 由发起方随意填写，页面只把它当作「对方自称的名字」展示，并同时显示回调地址。
 */
const MAX_APP_NAME = 40;

/** 去控制字符、合并空白、最多 40 个字符；空则返回 null（视为 prd 命令行）。 */
export function appNameOf(raw: string | undefined): string | null {
  // 先把空白（含 Tab、换行）合并成空格，再删其余控制字符
  const s = (raw ?? "").replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return s ? [...s].slice(0, MAX_APP_NAME).join("") : null;
}

/**
 * 令牌名：命令行 `CLI on <client 或本服务主机名>`（原样）；
 * 工具 `<工具名> on <client>`，没给 client 时只用工具名（不拿服务端主机名冒充用户的机器）。
 */
export function tokenNameOf(app: string | null, client: string | undefined, serverHost: string): string {
  const c = (client ?? "").trim();
  if (app) return c ? `${app} on ${c}` : app;
  return `CLI on ${c || serverHost || "unknown-host"}`;
}
