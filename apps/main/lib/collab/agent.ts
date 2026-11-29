import { isCollabEnabled, isUuid, STATE_LABEL, type TreeEntry } from "@prd-lab/core";
import { agentError, agentHeaders, agentJson, agentText } from "@/lib/agent/respond";
import type { ShareSessionOk } from "@/lib/share/share-session";
import { gateway, GatewayRpcError } from "./gateway-client";
import { parseRepoPath, rawHeaders } from "./content";
import { buildVisitorCard, CollabError, groupCards, listVersionRows, loadGitContext, visibleOid } from "./service";
import { collabProjectOfVersion, visitorVersion, type VisitorContext } from "./share";

/**
 * 访客 Agent 入口 `/share/:shareId/agent/v1/…` 的 collab 分支（设计 P8：按版本拉取，不能拉 Git）：
 *
 *   README.md              用法
 *   versions               版本列表（不含已放弃；不含提交记录、退回原因、作者）
 *   v/:versionId           版本信息
 *   v/:versionId/files     本版全部文件（递归，含大小）
 *   v/:versionId/raw/<路径> 单个文件原文（一律纯文本 / Markdown / 位图，不可执行）
 *
 * 不是协同项目的链接返回 null，原逻辑继续。
 */
export async function collabAgentResponse(input: {
  session: ShareSessionOk;
  shareId: string;
  rest: string[];
  origin: string;
  head: boolean;
}): Promise<Response | null> {
  const project = await collabProjectOfVersion(input.session.versionId);
  if (!project) return null;
  if (!isCollabEnabled() || project.archivedAt) {
    return agentError(404, "share_not_found", "访客链接不存在", "请核对链接号，或向开发要新的访客链接");
  }
  const c: VisitorContext = { session: input.session, project };
  const root = `${input.origin}/share/${input.shareId}/agent/v1`;
  const { rest } = input;
  try {
    if (rest.length === 1 && rest[0] === "README.md") return agentText(readme(project.name, root), "text/markdown; charset=utf-8");
    if (rest.length === 1 && rest[0] === "versions") return await versionsList(c);
    if (rest[0] === "v" && rest.length >= 2) {
      const vid = rest[1]!;
      if (!isUuid(vid)) return notFoundVersion(root);
      const tail = rest.slice(2);
      if (tail.length === 0) return await versionInfo(c, vid, root);
      if (tail.length === 1 && tail[0] === "files") return await versionFiles(c, vid);
      if (tail.length >= 2 && tail[0] === "raw") return await versionRaw(c, vid, tail.slice(1).join("/"), input.head);
    }
    return agentError(404, "not_found", "没有这个地址", `接口用法见 ${root}/README.md`);
  } catch (e) {
    if (e instanceof CollabError && e.code === "not_found") return notFoundVersion(root);
    if (e instanceof CollabError && e.code === "validation_error") {
      return agentError(400, "invalid_path", "路径不合法", `用 ${root}/versions 找到版本后看 files`);
    }
    if (e instanceof CollabError && e.code === "repo_not_ready") {
      return agentError(409, "repo_not_ready", "项目还没有初始化完成", "稍后再试");
    }
    if (e instanceof GatewayRpcError) {
      if (e.code === "not_found") return agentError(404, "file_not_found", "本版没有这个文件", `用 ${root}/versions 找到版本后看 files`);
      return agentError(503, "unavailable", "协同服务暂时不可用", "稍后重试同一条命令");
    }
    throw e;
  }
}

function notFoundVersion(root: string): Response {
  return agentError(404, "version_not_found", "没有这个版本", `用 ${root}/versions 查看现有版本及其 ID`);
}

function readme(projectName: string, root: string): string {
  return [
    `# ${projectName}（PRD-Lab 协同项目 · 访客 Agent 接口）`,
    "",
    "按版本读取方案资料（只读）。先列版本，再按版本读文件；建议先读根目录 AGENTS.md 的「项目索引」专节，按 readingOrder 阅读。",
    "",
    `- 版本列表：GET ${root}/versions`,
    `- 版本信息：GET ${root}/v/<版本ID>`,
    `- 版本文件：GET ${root}/v/<版本ID>/files`,
    `- 文件原文：GET ${root}/v/<版本ID>/raw/<路径>`,
    "",
    "状态：草稿 = 作者最新已上传内容；待审核 = 申请定稿时冻结的内容；定稿 = 定稿内容。",
    "有访问密码时，先向 /share/<链接号>/api/login 用 POST 提交 {\"password\":\"…\"} 并保存 cookie，之后每条命令带上 cookie。",
  ].join("\n");
}

async function versionsList(c: VisitorContext): Promise<Response> {
  if (c.project.repoStatus !== "ready") return agentJson({ project: { name: c.project.name }, versions: [] });
  const rows = (await listVersionRows(c.project.id)).filter((v) => v.state !== "abandoned");
  const ctx = await loadGitContext(c.project.id);
  const grouped = groupCards(rows.map((v) => buildVisitorCard(v, ctx)));
  const flat = grouped.flatMap(({ revisions, ...p }) => [p, ...revisions]);
  return agentJson({
    project: { name: c.project.name },
    versions: flat.map((v) => ({
      id: v.id,
      number: v.number,
      name: v.name,
      kind: v.kind,
      seriesId: v.seriesId,
      state: v.state,
      stateLabel: STATE_LABEL[v.state],
      commitOid: v.headOid,
      finalizedAt: v.finalizedAt,
    })),
  });
}

async function versionInfo(c: VisitorContext, vid: string, root: string): Promise<Response> {
  const { version, ctx } = await visitorVersion(c, vid);
  const card = buildVisitorCard(version, ctx);
  const base = `${root}/v/${vid}`;
  return agentJson({
    project: { name: c.project.name },
    version: { ...card, stateLabel: STATE_LABEL[card.state] },
    links: { files: `${base}/files`, raw: `${base}/raw/<路径>` },
  });
}

const MAX_FILES = 5000;
const MAX_DIRS = 500;

async function versionFiles(c: VisitorContext, vid: string): Promise<Response> {
  const { version, ctx } = await visitorVersion(c, vid);
  const oid = visibleOid(version, ctx);
  const files: Array<{ path: string; size: number | null }> = [];
  const queue = [""];
  let dirs = 0;
  let truncated = false;
  while (queue.length > 0) {
    if (dirs >= MAX_DIRS || files.length >= MAX_FILES) {
      truncated = true;
      break;
    }
    const dir = queue.shift()!;
    dirs += 1;
    const tree = await gateway.tree(c.project.id, oid, dir);
    for (const e of tree.entries as TreeEntry[]) {
      if (e.type === "tree") queue.push(e.path);
      else files.push({ path: e.path, size: e.size });
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return agentJson({ versionId: vid, commitOid: oid, files: files.slice(0, MAX_FILES), truncated });
}

async function versionRaw(c: VisitorContext, vid: string, rawPath: string, head: boolean): Promise<Response> {
  const path = parseRepoPath(rawPath, { allowEmpty: false });
  const { version, ctx } = await visitorVersion(c, vid);
  const blob = await gateway.blob(c.project.id, visibleOid(version, ctx), path);
  const h = rawHeaders(path, blob.contentLength);
  const headers = agentHeaders({
    "Content-Type": h.get("content-type")!,
    ...(h.has("content-length") ? { "Content-Length": h.get("content-length")! } : {}),
  });
  if (head) {
    await blob.body?.cancel();
    return new Response(null, { status: 200, headers });
  }
  return new Response(blob.body, { status: 200, headers });
}
