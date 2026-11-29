import type { UserRc } from "./rc";

/**
 * Git credential helper 协议（`git help credential`）：git 以 `<helper> get|store|erase` 调用，
 * 经 stdin 传 `key=value` 行（空行或 EOF 结束）。`get` 时回答 username / password；`store`、`erase` 不做任何事。
 *
 * 只对 ~/.prdrc 里 endpoint 的同一协议与主机（含端口）回答，避免令牌被发给别的站点；
 * 带 path 时只回答 `/git/` 下的请求。密码位放 prd_ 令牌（git-gateway 接受 Basic，用户名不参与校验）。
 */

export const GIT_CREDENTIAL_USERNAME = "prd";

export function parseCredentialInput(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (line === "") break;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

function defaultPort(protocol: string): string {
  return protocol === "https" ? "443" : protocol === "http" ? "80" : "";
}

function normHost(protocol: string, host: string): string {
  const lower = host.toLowerCase();
  const port = defaultPort(protocol);
  return port && lower.endsWith(`:${port}`) ? lower.slice(0, -(port.length + 1)) : lower;
}

/** 返回要写给 git 的 stdout；不回答时返回空串（git 会继续问下一个助手或失败）。 */
export function answerCredential(action: string | undefined, input: Record<string, string>, rc: UserRc | null): string {
  if (action !== "get" || !rc) return "";
  let endpoint: URL;
  try {
    endpoint = new URL(rc.endpoint);
  } catch {
    return "";
  }
  const protocol = endpoint.protocol.replace(/:$/, "");
  if (input.protocol !== protocol) return "";
  if (!input.host || normHost(protocol, input.host) !== normHost(protocol, endpoint.host)) return "";
  if (input.path !== undefined && !input.path.replace(/^\/+/, "").startsWith("git/")) return "";
  return `username=${GIT_CREDENTIAL_USERNAME}\npassword=${rc.token}\n`;
}
