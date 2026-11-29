import {
  COLLAB_CONTRACT_VERSION,
  COLLAB_PREVIEW_TTL_SECONDS,
  collabPreviewPath,
  issueCollabPreviewSig,
  MAIN_REF,
  STATE_LABEL,
  type AgentPromptResponse,
  type CollabPreviewSubject,
  type PreviewLinkResponse,
} from "@prd-lab/core";
import { rawContentType } from "@prd-lab/core/repo";
import { sniffContentType } from "@prd-lab/core/zip-utils";
import type { Session } from "@/lib/api/auth-guard";
import { previewOrigin } from "@/lib/repo/route-helpers";
import { gateway } from "./gateway-client";
import { gitUrlOf } from "./projects";
import {
  CollabError,
  descriptionOf,
  loadGitContext,
  loadReadableVersion,
  requireReady,
  targetLineOf,
  visibleOid,
  type GitContext,
  type VersionRow,
} from "./service";

const CV = COLLAB_CONTRACT_VERSION;

/** 仓库内相对路径：不越界、无控制字符、不以 / 开头；空串 = 根目录。 */
export function parseRepoPath(raw: string | null, opts: { allowEmpty: boolean }): string {
  const p = (raw ?? "").replace(/\/+$/, "");
  if (!p) {
    if (opts.allowEmpty) return "";
    throw new CollabError("validation_error", "path required");
  }
  // eslint-disable-next-line no-control-regex
  if (p.length > 1024 || p.startsWith("/") || /[\x00-\x1f\x7f\\]/.test(p) || p.split("/").some((s) => s === "" || s === "." || s === "..")) {
    throw new CollabError("validation_error", "invalid path");
  }
  return p;
}

/** 主站域名下返回仓库原文：一律不可执行（沙箱 + 不嗅探 + HTML/SVG 等按纯文本），设计 T7 的预览走预览站 /c。 */
export function rawHeaders(path: string, contentLength: number | null): Headers {
  const h = new Headers({
    "Content-Type": rawContentType(path, sniffContentType(path)),
    "Content-Security-Policy": "sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  if (contentLength !== null && Number.isFinite(contentLength)) h.set("Content-Length", String(contentLength));
  return h;
}

export async function treeResponse(pid: string, oid: string, rawPath: string | null): Promise<Response> {
  const path = parseRepoPath(rawPath, { allowEmpty: true });
  const tree = await gateway.tree(pid, oid, path);
  return Response.json({ contractVersion: CV, commitOid: tree.commitOid, path: tree.path, entries: tree.entries });
}

export async function rawResponse(pid: string, oid: string, rawPath: string | null): Promise<Response> {
  const path = parseRepoPath(rawPath, { allowEmpty: false });
  const blob = await gateway.blob(pid, oid, path);
  return new Response(blob.body, { status: 200, headers: rawHeaders(path, blob.contentLength) });
}

async function readableWithContext(session: Session, vid: string): Promise<{ pid: string; version: VersionRow; ctx: GitContext; isMember: boolean; projectName: string }> {
  const { access, version } = await loadReadableVersion(vid, session.userId);
  requireReady(access);
  const ctx = await loadGitContext(access.project.id);
  return {
    pid: access.project.id,
    version,
    ctx,
    isMember: access.membership.status === "member",
    projectName: access.project.name,
  };
}

export async function versionTree(session: Session, vid: string, url: URL): Promise<Response> {
  const { pid, version, ctx } = await readableWithContext(session, vid);
  return treeResponse(pid, visibleOid(version, ctx), url.searchParams.get("path"));
}

export async function versionRaw(session: Session, vid: string, url: URL): Promise<Response> {
  const { pid, version, ctx } = await readableWithContext(session, vid);
  return rawResponse(pid, visibleOid(version, ctx), url.searchParams.get("path"));
}

/** 签发预览签名地址（设计 T7）：只为当前可见的版本头、冻结提交或定稿提交签发。 */
export function signPreviewLink(input: {
  pid: string;
  oid: string;
  sub: CollabPreviewSubject;
  origin: string;
  path: string;
}): PreviewLinkResponse {
  const now = Math.floor(Date.now() / 1000);
  const sig = issueCollabPreviewSig({ pid: input.pid, oid: input.oid, sub: input.sub, origin: input.origin }, COLLAB_PREVIEW_TTL_SECONDS, now);
  return {
    url: `${previewOrigin()}${collabPreviewPath(sig, input.pid, input.oid, input.path)}`,
    expiresAt: new Date((now + COLLAB_PREVIEW_TTL_SECONDS) * 1000).toISOString(),
  };
}

export async function readPreviewPath(request: Request): Promise<string> {
  const text = await request.text();
  if (!text.trim()) return "";
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new CollabError("validation_error", "invalid JSON");
  }
  const raw = (body as { path?: unknown } | null)?.path;
  if (raw === undefined || raw === null || raw === "") return "";
  if (typeof raw !== "string") throw new CollabError("validation_error", "path must be string");
  return parseRepoPath(raw, { allowEmpty: true });
}

export async function versionPreviewLink(session: Session, vid: string, request: Request, origin: string): Promise<Response> {
  const path = await readPreviewPath(request);
  const { pid, version, ctx } = await readableWithContext(session, vid);
  const link = signPreviewLink({ pid, oid: visibleOid(version, ctx), sub: { kind: "user", userId: session.userId }, origin, path });
  return Response.json({ contractVersion: CV, ...link });
}

/** 复制给 Agent 的上下文（设计 T5）：非成员不含 Git 地址与 Git 命令。 */
export async function versionAgentPrompt(session: Session, vid: string, origin: string): Promise<Response> {
  const { pid, version, ctx, isMember, projectName } = await readableWithContext(session, vid);
  const head = visibleOid(version, ctx);
  const target = targetLineOf(version, ctx);
  const api = `${origin}/api/collab/v1`;
  const gitUrl = isMember ? gitUrlOf(origin, pid) : null;
  const lines: string[] = [
    `# PRD-Lab 协同项目：${projectName}`,
    "",
    `- 版本：${version.number} ${version.name}（${STATE_LABEL[version.state]}）`,
    `- 版本 ID：${version.id}`,
    `- 当前内容提交：${head}`,
    `- 目标线：${target.ref === MAIN_REF ? "正式内容（main）" : target.ref}`,
  ];
  if (version.goal) lines.push(`- 目标：${version.goal}`);
  const desc = descriptionOf(version);
  if (desc.length > 0) {
    lines.push("", "## 版本描述", ...desc.map((d) => `- ${d.kind ? `【${d.kind}】` : ""}${d.text}`));
  }
  lines.push(
    "",
    "## 读取资料",
    "先读根目录 AGENTS.md 的「项目索引」专节，按 readingOrder 阅读。",
    `- 文件树：GET ${api}/versions/${version.id}/tree?path=<目录>`,
    `- 文件原文：GET ${api}/versions/${version.id}/raw?path=<路径>`,
    "请求需带 `Authorization: Bearer <prd_ 令牌>`（prd CLI 已登录时可用 `prd` 命令代劳）。",
  );
  if (gitUrl) {
    lines.push(
      "",
      "## 用 Git 拉取（成员）",
      "```",
      `git clone ${gitUrl}`,
      `git fetch origin refs/heads/versions/${version.id}`,
      "```",
      `推送到自己的版本：\`git push origin HEAD:refs/heads/versions/${version.id}\`，或使用 \`prd push\`。`,
    );
  }
  const body: AgentPromptResponse = { contractVersion: CV, prompt: lines.join("\n"), gitUrl };
  return Response.json(body);
}
