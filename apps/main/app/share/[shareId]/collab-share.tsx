import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, isCollabEnabled, isUuid, shareLinks, STATE_LABEL, type TreeEntry } from "@prd-lab/core";
import { getShareSession } from "@/lib/share/share-session";
import { gateway, GatewayRpcError } from "@/lib/collab/gateway-client";
import { collabProjectOfVersion } from "@/lib/collab/share";
import {
  buildVisitorCard,
  groupCards,
  listVersionRows,
  loadGitContext,
  visibleOid,
} from "@/lib/collab/service";

/**
 * /share/[shareId] 的协同项目分支（设计 D9 / P8）：默认版本列表，`?version=<版本ID>` 直达某版本，页头可回列表。
 * 链接不是协同项目时返回 null，分享页照旧。
 *
 * 这里只做入口分流与最小可用的服务端渲染；正式访客页面 UI 由 UI 单接入（数据接口见
 * `/share/[shareId]/api/collab/**`），届时替换本文件的渲染部分即可。
 */
export async function renderCollabShare(
  shareId: string,
  search: Record<string, string | string[] | undefined>,
): Promise<React.ReactElement | null> {
  const [link] = await db.select({ versionId: shareLinks.versionId }).from(shareLinks).where(eq(shareLinks.id, shareId)).limit(1);
  if (!link) return null;
  const project = await collabProjectOfVersion(link.versionId);
  if (!project) return null;
  if (!isCollabEnabled() || project.archivedAt) {
    return <Panel title="链接不存在" message="该分享链接不存在或已被撤销。" />;
  }

  const version = typeof search.version === "string" ? search.version : null;
  const session = await getShareSession(shareId);
  if (session.kind === "revoked") return <Panel title="分享已撤销" message="该分享链接已被撤销，无法再访问。" />;
  if (session.kind !== "ok") {
    redirect(`/share/${shareId}/login${version ? `?version=${encodeURIComponent(version)}` : ""}`);
  }
  if (project.repoStatus !== "ready") return <Panel title={project.name} message="项目还没有初始化完成，请稍后再来。" />;

  let rows, ctx;
  try {
    [rows, ctx] = await Promise.all([listVersionRows(project.id), loadGitContext(project.id)]);
  } catch (e) {
    if (e instanceof GatewayRpcError) return <Panel title={project.name} message="服务暂时不可用，请稍后刷新。" />;
    throw e;
  }
  const visible = rows.filter((v) => v.state !== "abandoned");

  if (version !== null) {
    const selected = isUuid(version) ? visible.find((v) => v.id === version) : undefined;
    // 已放弃、别项目或不存在的版本 → 回到列表
    if (!selected) redirect(`/share/${shareId}`);
    const card = buildVisitorCard(selected, ctx);
    let entries: TreeEntry[] = [];
    try {
      entries = (await gateway.tree(project.id, visibleOid(selected, ctx), "")).entries;
    } catch (e) {
      if (!(e instanceof GatewayRpcError)) throw e;
    }
    return (
      <Shell title={project.name}>
        <a href={`/share/${shareId}`} className="text-[12px] text-ink-500 hover:text-ink-900" data-testid="collab-share-back">
          ← 返回版本列表
        </a>
        <h2 className="mt-3 text-[16px] font-semibold text-ink-900">
          {card.number} {card.name} <span className="text-[12px] text-ink-500">{STATE_LABEL[card.state]}</span>
        </h2>
        <ul className="mt-3 text-[13px] text-ink-700" data-testid="collab-share-files">
          {entries.map((e) => (
            <li key={e.path}>
              {e.type === "tree" ? `${e.name}/` : e.name}
            </li>
          ))}
        </ul>
      </Shell>
    );
  }

  const grouped = groupCards(visible.map((v) => buildVisitorCard(v, ctx)));
  return (
    <Shell title={project.name}>
      {grouped.length === 0 ? (
        <p className="text-[13px] text-ink-500">还没有版本。</p>
      ) : (
        <ul className="space-y-2" data-testid="collab-share-versions">
          {grouped.flatMap(({ revisions, ...p }) => [p, ...revisions]).map((c) => (
            <li key={c.id} className={c.kind === "revision" ? "pl-6" : ""}>
              <a href={`/share/${shareId}?version=${c.id}`} className="text-[13px] text-ink-900 hover:underline">
                {c.number} {c.name}
              </a>{" "}
              <span className="text-[12px] text-ink-500">{STATE_LABEL[c.state]}</span>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

/** 登录页的 collab 分支：返回登录后回到的内容地址；不是协同项目 null；功能开关关闭或项目归档 "hidden"。 */
export async function collabLoginTarget(
  shareId: string,
  versionId: string,
  version: string | string[] | undefined,
): Promise<string | "hidden" | null> {
  const project = await collabProjectOfVersion(versionId);
  if (!project) return null;
  if (!isCollabEnabled() || project.archivedAt) return "hidden";
  return `/share/${shareId}${typeof version === "string" && isUuid(version) ? `?version=${version}` : ""}`;
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-white" data-testid="collab-share-page">
      <header className="h-11 flex items-center gap-2 px-3 border-b border-ink-200">
        <span className="text-[13px] font-semibold text-ink-900">PRD-Lab</span>
        <span className="text-ink-300">·</span>
        <span className="text-[12px] text-ink-700">{title}</span>
        <div className="flex-1" />
        <span className="text-[11px] text-ink-500">访客模式</span>
      </header>
      <main className="p-6">{children}</main>
    </div>
  );
}

function Panel({ title, message }: { title: string; message: string }) {
  return (
    <main className="min-h-screen flex items-center justify-center bg-ink-50">
      <div className="w-[400px] max-w-[calc(100vw-32px)] bg-white border border-ink-200 rounded-[var(--radius-lg)] p-8 text-center">
        <h1 className="text-[18px] font-semibold tracking-tight text-ink-900 mb-2">{title}</h1>
        <p className="text-[13px] text-ink-500 leading-[1.55]">{message}</p>
      </div>
    </main>
  );
}
