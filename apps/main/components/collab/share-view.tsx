"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { useRouter } from "next/navigation";
import { ArrowLeft, ExternalLink, File, Folder } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiFetch, collabShareApi, type ApiError } from "@/lib/api-client";
import { RevisionIndent, StateBadge, VersionCard } from "./version-card";
import type { CollabVisitorVersionCard, TreeApiResponse, TreeEntry, VisitorVersionListResponse } from "./types";
import {
  collabErrorText,
  findCard,
  flattenCards,
  NO_ACTIONS,
  resolveVisitorSelection,
  viewButton,
  type CardGroup,
} from "./view-model";

type VisitorGroup = CardGroup<CollabVisitorVersionCard>;

function isUnauthorized(err: unknown): boolean {
  return (err as ApiError | null)?.error_code === "unauthorized";
}

const silentGet = <T,>(url: string) => apiFetch<T>(url, undefined, { silent: true });

/**
 * 分享链接访客页（协同项目，P8）：默认版本卡片列表（含草稿、待审核），`?version=<版本ID>` 直达该版本的文件、文档与 Demo，
 * 页头「返回版本列表」。无效版本参数（已放弃、别项目、不存在）回到列表。
 * 不显示提交记录、退回原因、成员与任何操作。数据来自 `/share/{shareId}/api/collab/**`（凭分享会话）。
 */
export function CollabShareView({
  shareId,
  projectName,
  versionParam,
}: {
  shareId: string;
  projectName: string;
  versionParam: string | null;
}) {
  const router = useRouter();
  const { data, error } = useSWR<VisitorVersionListResponse>(collabShareApi.versionsKey(shareId), silentGet);
  const groups = (data?.versions ?? []) as VisitorGroup[];
  const selection = data ? resolveVisitorSelection(groups, versionParam) : null;

  useEffect(() => {
    if (error && isUnauthorized(error)) window.location.assign(`/share/${shareId}/login`);
  }, [error, shareId]);
  useEffect(() => {
    if (selection?.mode === "back") router.replace(`/share/${shareId}`);
  }, [selection?.mode, router, shareId]);

  let body: React.ReactNode;
  if (error) body = <Notice>{isUnauthorized(error) ? "请先输入访问密码" : "版本没有加载出来，请刷新重试"}</Notice>;
  else if (!selection || selection.mode === "back") body = <Notice>加载中...</Notice>;
  else if (selection.mode === "list") body = <VisitorVersionList shareId={shareId} groups={groups} />;
  else
    body = (
      <VisitorVersionDetail
        shareId={shareId}
        card={selection.card}
        sourceNumber={findCard(groups, selection.card.sourceFinalId)?.number ?? null}
      />
    );

  return (
    <CollabShareShell projectName={data?.project.name ?? projectName} showBack={versionParam !== null && selection?.mode === "version"} shareId={shareId}>
      {body}
    </CollabShareShell>
  );
}

export function CollabShareShell({
  projectName,
  shareId,
  showBack,
  children,
}: {
  projectName: string;
  shareId: string;
  showBack: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen flex flex-col bg-white" data-testid="collab-share-page">
      <header className="h-11 flex items-center gap-2 px-3 border-b border-ink-200 bg-white shrink-0 select-none" role="banner">
        <div className="flex items-center gap-1.5">
          <div className="w-5 h-5 rounded-[var(--radius-sm)] bg-ink-900 text-ink-50 text-[10px] font-semibold flex items-center justify-center">
            P
          </div>
          <span className="text-[13px] font-semibold tracking-tight text-ink-900">PRD-Lab</span>
        </div>
        <div className="h-4 w-px bg-ink-200" aria-hidden />
        <span className="text-[12px] font-medium text-ink-700 truncate" data-testid="collab-share-project">
          {projectName}
        </span>
        {showBack ? (
          <>
            <div className="h-4 w-px bg-ink-200" aria-hidden />
            <a
              href={`/share/${shareId}`}
              className="inline-flex items-center gap-1 text-[12px] text-ink-500 hover:text-ink-900"
              data-testid="collab-share-back"
            >
              <ArrowLeft size={12} strokeWidth={2.25} />
              返回版本列表
            </a>
          </>
        ) : null}
        <div className="flex-1" />
        <div className="text-[11px] text-ink-500">访客模式</div>
      </header>
      <main className="flex-1 bg-ink-50/30">
        <div className="max-w-[880px] mx-auto px-6 py-8">{children}</div>
      </main>
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="py-16 text-center text-[13px] text-ink-500">{children}</div>;
}

/** 访客版本卡片列表：主版本倒序，修订挂原卡下；「查看」进入该版本。 */
export function VisitorVersionList({ shareId, groups }: { shareId: string; groups: VisitorGroup[] }) {
  const rows = flattenCards(groups, { showAbandoned: false });
  if (rows.length === 0) return <Notice>还没有版本</Notice>;
  return (
    <div className="space-y-3" data-testid="collab-share-versions">
      {rows.map(({ card, depth }) => {
        const node = (
          <VersionCard
            card={card}
            depth={depth}
            sourceNumber={findCard(groups, card.sourceFinalId)?.number ?? null}
            mode="visitor"
            actions={NO_ACTIONS}
            viewHref={`/share/${shareId}?version=${encodeURIComponent(card.id)}`}
          />
        );
        return depth === 1 ? <RevisionIndent key={card.id}>{node}</RevisionIndent> : <div key={card.id}>{node}</div>;
      })}
    </div>
  );
}

/**
 * 访客看某一版：版本信息 + 「打开 Demo」+ 文件列表（文档与资源在新标签页打开）。
 * 草稿看最新已上传内容，待审核看冻结内容，定稿看定稿内容（服务端按状态取提交）。
 */
export function VisitorVersionDetail({
  shareId,
  card,
  sourceNumber,
}: {
  shareId: string;
  card: CollabVisitorVersionCard;
  sourceNumber: string | null;
}) {
  const [path, setPath] = useState("");
  useEffect(() => setPath(""), [card.id]);
  const view = viewButton(card);
  const { data: tree, error } = useSWR<TreeApiResponse>(
    view.enabled ? collabShareApi.treeKey(shareId, card.id, path) : null,
    silentGet,
  );

  const open = async (filePath = "") => {
    try {
      const { url } = await collabShareApi.previewLink(shareId, card.id, filePath);
      window.open(url, "_blank", "noopener");
    } catch (e) {
      if (isUnauthorized(e)) {
        window.location.assign(`/share/${shareId}/login`);
        return;
      }
      toast.error(collabErrorText(e));
    }
  };

  return (
    <div className="space-y-4" data-testid="collab-share-version">
      <section className="border border-ink-200 rounded-[var(--radius-lg)] bg-white p-5">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-[17px] font-semibold text-ink-900 break-words">
            {card.name}
            <span className="ml-2 font-mono text-[13px] font-normal text-ink-500">{card.number}</span>
          </h1>
          <StateBadge state={card.state} />
        </div>
        {card.kind === "revision" && sourceNumber ? (
          <p className="text-[12px] text-ink-600 mt-1">
            {card.onMaintenance ? `基于 ${sourceNumber} 订正，不随新版更新` : `修订自 ${sourceNumber}`}
          </p>
        ) : null}
        {card.goal ? (
          <p className="mt-3 text-[13px] text-ink-700">
            <span className="text-ink-500">目标：</span>
            {card.goal}
          </p>
        ) : null}
        {(card.description ?? []).length > 0 ? (
          <ul className="mt-3 list-disc pl-5 space-y-1 text-[13px] text-ink-800">
            {(card.description ?? []).map((d, i) => (
              <li key={i}>
                {d.kind ? <span className="text-ink-500">{d.kind}：</span> : null}
                {d.text}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-4">
          <Button variant="primary" size="md" onClick={() => void open("")} disabled={!view.enabled} data-testid="collab-share-open-demo">
            <ExternalLink size={13} strokeWidth={2.25} />
            {view.enabled ? "打开 Demo" : view.hint}
          </Button>
        </div>
      </section>

      {view.enabled ? (
        <section className="border border-ink-200 rounded-[var(--radius-lg)] bg-white overflow-hidden" data-testid="collab-share-files">
          <div className="px-4 py-2.5 border-b border-ink-150 text-[12px] text-ink-500 flex items-center gap-2">
            <span>文件 · 点击在新窗口打开</span>
            {path ? (
              <>
                <span className="text-ink-300">·</span>
                <button type="button" className="hover:text-ink-900" onClick={() => setPath(parentDir(path))}>
                  上一级
                </button>
                <span className="font-mono text-ink-700 truncate">{path}/</span>
              </>
            ) : null}
          </div>
          {error ? (
            <Notice>文件没有加载出来</Notice>
          ) : !tree ? (
            <Notice>加载中...</Notice>
          ) : (
            <FileRows entries={tree.entries} onFolder={setPath} onFile={(p) => void open(p)} />
          )}
        </section>
      ) : null}
    </div>
  );
}

export function parentDir(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** 目录在前、文件在后，各自按名称排序。 */
export function sortEntries(entries: TreeEntry[]): TreeEntry[] {
  return [...entries].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "tree" ? -1 : 1));
}

function FileRows({ entries, onFolder, onFile }: { entries: TreeEntry[]; onFolder: (p: string) => void; onFile: (p: string) => void }) {
  if (entries.length === 0) return <Notice>这个目录是空的</Notice>;
  return (
    <ul>
      {sortEntries(entries).map((e) => (
        <li key={e.path} className="border-b border-ink-150 last:border-b-0">
          <button
            type="button"
            onClick={() => (e.type === "tree" ? onFolder(e.path) : onFile(e.path))}
            className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-ink-50 focus:outline-none focus:bg-ink-50"
            data-testid="collab-share-file-row"
            data-path={e.path}
          >
            <span className="shrink-0 text-ink-500">
              {e.type === "tree" ? <Folder size={14} strokeWidth={2.25} /> : <File size={14} strokeWidth={2.25} />}
            </span>
            <span className="flex-1 min-w-0 text-[13px] text-ink-900 font-mono break-all">
              {e.name}
              {e.type === "tree" ? "/" : ""}
            </span>
            {e.type === "blob" ? <ExternalLink size={13} strokeWidth={2.25} className="shrink-0 text-ink-400" /> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
