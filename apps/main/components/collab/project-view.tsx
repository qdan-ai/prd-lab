"use client";

import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Bot, ChevronDown, Copy, MoreHorizontal, Plus, RotateCw, Share2, Terminal, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ShareDialog } from "@/components/share-dialog";
import { ProjectVisibilityDialog } from "@/components/project-visibility-dialog";
import { DeleteProjectModal } from "@/components/delete-project-modal";
import { VisibilityChip } from "@/components/workbench/tab-panel";
import { formatRelative } from "@/components/workbench/format";
import { apiFetch, collabApi, collabKeys, mutateCollabProject } from "@/lib/api-client";
import { copyText } from "@/lib/copy-text";
import { cn } from "@/lib/utils";
import { CollabChip } from "./collab-chip";
import { CreateVersionDialog, type CreateVersionTarget } from "./create-version-dialog";
import { EditVersionDialog } from "./edit-version-dialog";
import { CommitsDrawer, ConfirmDialog, ReviewDialog, SubmitDialog } from "./version-dialogs";
import { RevisionIndent, VersionCard } from "./version-card";
import type { ActionResponse, CollabProject, CollabVersionCard, ProjectResponse, VersionDetailResponse, VersionListResponse } from "./types";
import {
  agentPromptVersionId,
  canManageShares,
  cardActions,
  collabErrorText,
  findCard,
  flattenCards,
  needsPolling,
  pullCommand,
  revisionBaseNumber,
  seriesCurrentFinalId,
  suggestRevisionNumber,
  takenNumbers,
  type CardGroup,
  type Viewer,
} from "./view-model";

const silentGet = <T,>(url: string) => apiFetch<T>(url, undefined, { silent: true });

/** 复制某个版本「给 Agent 的说明」：版本信息、读取接口，成员另含 Git 拉取与推送命令（服务端按身份生成）。 */
async function copyAgentPrompt(versionId: string): Promise<void> {
  try {
    const { prompt } = await collabApi.agentPrompt(versionId);
    if (await copyText(prompt)) toast.success("已复制，粘贴给 Agent 即可");
    else toast.error("复制失败，请稍后再试");
  } catch (e) {
    toast.error(collabErrorText(e));
  }
}

interface Props {
  project: { id: string; name: string; visibility: "private" | "team" };
  currentUserId: string;
  /** 系统方案：项目级分享挂在它上面（界面不显示） */
  systemVersionId: string | null;
  /** 项目创建者：可删除项目 */
  canDelete: boolean;
  canChangeVisibility: boolean;
}

/** 协同项目页（P5 / 网页 R1）：顶部项目信息与入口，下方版本卡片流。数据来自 /api/collab/v1。 */
export function CollabProjectView({ project, currentUserId, systemVersionId, canDelete, canChangeVisibility }: Props) {
  const [showAbandoned, setShowAbandoned] = useState(false);
  const { data: projectData, error: projectError } = useSWR<ProjectResponse>(collabKeys.project(project.id), silentGet);
  const { data: listData, error: listError } = useSWR<VersionListResponse>(
    collabKeys.versions(project.id, showAbandoned),
    silentGet,
  );
  const info = projectData?.project ?? null;
  const groups = (listData?.versions ?? []) as CardGroup<CollabVersionCard>[];

  const [createTarget, setCreateTarget] = useState<CreateVersionTarget | null>(null);
  const [submitCard, setSubmitCard] = useState<CollabVersionCard | null>(null);
  const [reviewCard, setReviewCard] = useState<CollabVersionCard | null>(null);
  const [commitsCard, setCommitsCard] = useState<CollabVersionCard | null>(null);
  const [abandonCard, setAbandonCard] = useState<CollabVersionCard | null>(null);
  const [editCard, setEditCard] = useState<CollabVersionCard | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [visibilityOpen, setVisibilityOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const viewer: Viewer = {
    userId: currentUserId,
    isCreator: info ? info.ownerId === currentUserId : false,
    isMember: info?.myRole != null,
    isAdmin: info?.myRole === "admin",
  };
  const repoReady = info?.repoStatus === "ready";
  const rows = useMemo(() => flattenCards(groups, { showAbandoned }), [groups, showAbandoned]);
  const finalizingIds = rows.filter((r) => needsPolling(r.card)).map((r) => r.card.id);

  const runAction = async (card: CollabVersionCard, action: "withdraw" | "abandon" | "resume", okText: string) => {
    setBusyId(card.id);
    try {
      await collabApi.action<ActionResponse>(project.id, card.id, action, { expectedRev: card.rev });
      toast.success(okText);
      return true;
    } catch (e) {
      toast.error(collabErrorText(e));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const onView = async (card: CollabVersionCard) => {
    try {
      const { url } = await collabApi.previewLink(card.id);
      window.open(url, "_blank", "noopener");
    } catch (e) {
      toast.error(collabErrorText(e));
    }
  };

  // w-full：父级是 flex 列，mx-auto 会让宽度退回内容宽度，长内容在窄屏撑出视口（验收 P-7）
  return (
    <main className="w-full max-w-[880px] mx-auto px-4 sm:px-8 py-10 space-y-6" data-testid="collab-project-page">
      <CollabProjectHeader
        project={project}
        info={info}
        groups={groups}
        canDelete={canDelete}
        canChangeVisibility={canChangeVisibility}
        canShare={!!systemVersionId && canManageShares(info?.myRole ?? null)}
        onNewVersion={() => setCreateTarget({ kind: "primary" })}
        onShare={() => setShareOpen(true)}
        onVisibility={() => setVisibilityOpen(true)}
        onDelete={() => setDeleteOpen(true)}
      />

      <section className="space-y-3" data-testid="collab-version-list">
        <div className="flex items-center justify-between gap-3">
          {/* 计数与下方可见卡片一致（含修订；勾选后含已放弃） */}
          <h2 className="text-[14px] font-semibold text-ink-900">
            版本 <span className="text-ink-500 font-normal tabular-nums">{listData ? rows.length : ""}</span>
          </h2>
          <label className="flex items-center gap-1.5 text-[12px] text-ink-500 hover:text-ink-700 cursor-pointer select-none">
            <input
              type="checkbox"
              className="accent-ink-900"
              checked={showAbandoned}
              onChange={(e) => setShowAbandoned(e.target.checked)}
              data-testid="collab-show-abandoned"
            />
            显示已放弃的版本
          </label>
        </div>
        {projectError || listError ? (
          <EmptyBox>版本没有加载出来，请刷新重试</EmptyBox>
        ) : !listData ? (
          <CardSkeletons />
        ) : rows.length === 0 ? (
          <EmptyBox>
            还没有版本
            {viewer.isMember && repoReady ? "，点右上角「新建版本」开始" : ""}
          </EmptyBox>
        ) : (
          <VersionCardFlow
            groups={groups}
            showAbandoned={showAbandoned}
            viewer={viewer}
            repoReady={repoReady}
            busyId={busyId}
            onView={(c) => void onView(c)}
            onCommits={setCommitsCard}
            onSubmit={setSubmitCard}
            onReview={setReviewCard}
            onWithdraw={(c) => void runAction(c, "withdraw", `已撤回 ${c.number}，可以继续修改`)}
            onAbandon={setAbandonCard}
            onEdit={setEditCard}
            onCopyAgent={(c) => void copyAgentPrompt(c.id)}
            onResume={(c) => void runAction(c, "resume", `${c.number} 已恢复为草稿`)}
            onAddRevision={(c) =>
              setCreateTarget({
                kind: "revision",
                source: { id: c.id, number: c.number, name: c.name },
                suggestedNumber: suggestRevisionNumber(revisionBaseNumber(groups, c), takenNumbers(groups)),
              })
            }
          />
        )}
      </section>

      {finalizingIds.map((id) => (
        <FinalizingPoller key={id} projectId={project.id} versionId={id} />
      ))}

      <CreateVersionDialog projectId={project.id} target={createTarget} onClose={() => setCreateTarget(null)} />
      <EditVersionDialog projectId={project.id} card={editCard} currentUserId={currentUserId} onClose={() => setEditCard(null)} />
      <SubmitDialog
        projectId={project.id}
        card={submitCard}
        selfFinalize={viewer.isCreator}
        onClose={() => setSubmitCard(null)}
      />
      {viewer.isCreator ? <ReviewDialog projectId={project.id} card={reviewCard} onClose={() => setReviewCard(null)} /> : null}
      <CommitsDrawer card={commitsCard} onClose={() => setCommitsCard(null)} />
      <ConfirmDialog
        open={abandonCard !== null}
        title={`放弃 ${abandonCard?.number ?? ""}`}
        body="放弃后版本默认不在列表显示，编号仍被占用；作者或项目创建者可以随时恢复为草稿。"
        confirmLabel="放弃"
        danger
        pending={busyId !== null && busyId === abandonCard?.id}
        onClose={() => setAbandonCard(null)}
        onConfirm={async () => {
          if (!abandonCard) return;
          if (await runAction(abandonCard, "abandon", `已放弃 ${abandonCard.number}`)) setAbandonCard(null);
        }}
      />
      {systemVersionId && canManageShares(info?.myRole ?? null) ? (
        <ShareDialog
          open={shareOpen}
          version={{ id: systemVersionId, name: project.name }}
          description="项目级分享：访客打开链接看到版本列表（含草稿、待审核），可自选版本查看；链接后加 ?version=版本ID 可直达某一版"
          onClose={() => setShareOpen(false)}
        />
      ) : null}
      <ProjectVisibilityDialog
        target={visibilityOpen ? { ...project, ownedByMe: canDelete } : null}
        onClose={() => setVisibilityOpen(false)}
      />
      {canDelete ? (
        <DeleteProjectModal
          open={deleteOpen}
          target={{ id: project.id, name: project.name }}
          redirectTo="/projects"
          onClose={() => setDeleteOpen(false)}
        />
      ) : null}
    </main>
  );
}

function CardSkeletons() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="加载中">
      {[0, 1, 2].map((i) => (
        <div key={i} className="border border-ink-200 rounded-[var(--radius-lg)] bg-white px-5 py-4 space-y-3">
          <div className="flex items-center justify-between">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-4 w-10" />
          </div>
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-3 w-3/5" />
          <Skeleton className="h-3 w-2/5" />
        </div>
      ))}
    </div>
  );
}

function EmptyBox({ children }: { children: React.ReactNode }) {
  return (
    <div className="border border-dashed border-ink-200 rounded-[var(--radius-lg)] p-10 text-center text-[13px] text-ink-500 bg-ink-50">
      {children}
    </div>
  );
}

/** 定稿处理中：轮询版本详情，离开 finalizing 后刷新卡片流。 */
function FinalizingPoller({ projectId, versionId }: { projectId: string; versionId: string }) {
  const { data } = useSWR<VersionDetailResponse>(collabKeys.version(versionId), silentGet, { refreshInterval: 2000 });
  const state = data?.version.state;
  useEffect(() => {
    if (state && state !== "finalizing") {
      if (state === "final") toast.success(`${data!.version.number} 已定稿`);
      else if (data?.lastAttempt?.state === "failed") toast.error(`没有定稿：${data.lastAttempt.failReason ?? "请查看卡片说明"}`);
      mutateCollabProject(projectId);
    }
  }, [state, projectId, data]);
  return null;
}

// ---------------- 顶部 ----------------

export function CollabProjectHeader({
  project,
  info,
  groups,
  canDelete,
  canChangeVisibility,
  canShare,
  onNewVersion,
  onShare,
  onVisibility,
  onDelete,
}: {
  project: { id: string; name: string; visibility: "private" | "team" };
  info: CollabProject | null;
  groups: CardGroup[];
  canDelete: boolean;
  canChangeVisibility: boolean;
  canShare: boolean;
  onNewVersion: () => void;
  onShare: () => void;
  onVisibility: () => void;
  onDelete: () => void;
}) {
  const isMember = info?.myRole != null;
  const ready = info?.repoStatus === "ready";
  const pull = pullCommand(info?.gitUrl ?? null);
  const agentVid = agentPromptVersionId(info?.official?.versionId ?? null, groups);
  const agentNumber = info?.official?.number ?? (agentVid ? groups.find((g) => g.id === agentVid)?.number : null) ?? null;
  const [retrying, setRetrying] = useState(false);

  const onCopyPull = async () => {
    if (!pull) return;
    if (await copyText(pull)) toast.success("已复制拉取命令");
    else toast.error("复制失败，请手动选择");
  };
  const onRetry = async () => {
    setRetrying(true);
    try {
      await collabApi.retryInit(project.id);
      toast.success("已重新初始化");
    } catch (e) {
      toast.error(collabErrorText(e));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <section className="space-y-3" data-testid="collab-project-header">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0 max-w-full">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-[20px] font-semibold tracking-tight text-ink-900 truncate">{project.name}</h1>
            <CollabChip />
            <VisibilityChip visibility={project.visibility} />
          </div>
          <p className="text-[13px] text-ink-500 mt-1.5 tabular-nums" data-testid="collab-official">
            {info?.official ? (
              <>
                正式内容：<span className="font-mono text-ink-900">{info.official.number}</span>
                <span className="text-ink-700">（定稿于 <span suppressHydrationWarning>{formatRelative(info.official.finalizedAt)}</span>）</span>
              </>
            ) : info ? (
              "还没有正式内容"
            ) : (
              "加载中..."
            )}
          </p>
        </div>
        {/* 窄屏时操作区整体换到下一行，按钮再按需换行 */}
        <div className="flex items-center gap-1.5 flex-wrap min-w-0" data-testid="collab-project-actions">
          {isMember && ready ? (
            <Button variant="primary" size="md" onClick={onNewVersion} data-testid="collab-new-version">
              <Plus size={13} strokeWidth={2.25} />
              <span>新建版本</span>
            </Button>
          ) : null}
          {pull || agentVid ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" size="md" data-testid="collab-copy-menu">
                  <Copy size={13} strokeWidth={2.25} />
                  <span>复制</span>
                  <ChevronDown size={12} strokeWidth={2.25} className="text-ink-500 -mr-0.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" collisionPadding={16} className="w-[288px]">
                {agentVid ? (
                  <CopyMenuItem
                    icon={<Bot size={14} strokeWidth={2.25} />}
                    title="给 Agent 的说明"
                    hint={
                      <>
                        <span className="block">{`${info?.official ? `正式内容 ${agentNumber}` : (agentNumber ?? "最新版本")} 的说明、读取方式${pull ? "与 Git 命令" : ""}`}</span>
                        <span className="block">粘贴给 Claude Code 等 Agent 即可开工</span>
                      </>
                    }
                    onSelect={() => void copyAgentPrompt(agentVid)}
                    testId="collab-copy-agent"
                  />
                ) : null}
                {pull ? (
                  <CopyMenuItem
                    icon={<Terminal size={14} strokeWidth={2.25} />}
                    title="Git 拉取命令"
                    hint={pull}
                    mono
                    onSelect={() => void onCopyPull()}
                    testId="collab-copy-pull"
                  />
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {canShare ? (
            <Button variant="secondary" size="md" onClick={onShare} aria-label="分享" title="分享" data-testid="collab-share-button">
              <Share2 size={13} strokeWidth={2.25} />
              {/* 窄屏只留图标，操作区一行放下（回归 Q3） */}
              <span className="hidden sm:inline">分享</span>
            </Button>
          ) : null}
          {isMember ? (
            <Button variant="secondary" size="md" asChild>
              <Link href={`/projects/${project.id}/members`} aria-label="成员" title="成员" data-testid="collab-members-link">
                <Users size={13} strokeWidth={2.25} />
                <span className="hidden sm:inline">成员</span>
              </Link>
            </Button>
          ) : null}
          {canDelete || canChangeVisibility ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="项目操作" data-testid="collab-project-menu">
                  <MoreHorizontal size={14} strokeWidth={2.25} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canChangeVisibility ? (
                  <DropdownMenuItem onSelect={onVisibility}>
                    {project.visibility === "team" ? "改为私有" : "改为团队可见"}
                  </DropdownMenuItem>
                ) : null}
                {canDelete ? (
                  <DropdownMenuItem destructive className="gap-2" onSelect={onDelete} data-testid="collab-project-delete">
                    <Trash2 size={13} />
                    删除项目
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
      {info?.repoStatus === "initializing" ? (
        <p className="text-[13px] text-ink-600 border border-ink-200 rounded-[var(--radius-md)] px-3 py-2" data-testid="collab-repo-initializing">
          项目仓库正在初始化，稍后刷新即可开始新建版本
        </p>
      ) : null}
      {info?.repoStatus === "failed" ? (
        <div
          className="flex items-center justify-between gap-3 text-[13px] text-[color:var(--color-danger)] bg-danger-bg border border-[color:var(--color-danger)]/20 rounded-[var(--radius-md)] px-3 py-2"
          data-testid="collab-repo-failed"
        >
          <span>项目仓库初始化失败，可重试或删除项目</span>
          {canDelete ? (
            <Button variant="secondary" size="sm" onClick={onRetry} disabled={retrying} data-testid="collab-repo-retry">
              <RotateCw size={12} strokeWidth={2.25} />
              {retrying ? "重试中..." : "重试"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function CopyMenuItem({
  icon,
  title,
  hint,
  mono,
  onSelect,
  testId,
}: {
  icon: React.ReactNode;
  title: string;
  hint: React.ReactNode;
  mono?: boolean;
  onSelect: () => void;
  testId: string;
}) {
  return (
    <DropdownMenuItem className="items-start gap-2.5 py-2" onSelect={onSelect} data-testid={testId}>
      <span className="mt-0.5 shrink-0 text-ink-500">{icon}</span>
      <span className="min-w-0">
        <span className="block text-[13px] text-ink-900">{title}</span>
        <span className={cn("block mt-0.5 text-[11px] leading-[16px] text-ink-500", mono ? "font-mono truncate" : "break-words")}>
          {hint}
        </span>
      </span>
    </DropdownMenuItem>
  );
}

// ---------------- 卡片流 ----------------

type FlowHandlers = {
  onView: (c: CollabVersionCard) => void;
  onCommits: (c: CollabVersionCard) => void;
  onSubmit: (c: CollabVersionCard) => void;
  onReview: (c: CollabVersionCard) => void;
  onWithdraw: (c: CollabVersionCard) => void;
  onAbandon: (c: CollabVersionCard) => void;
  onResume: (c: CollabVersionCard) => void;
  onAddRevision: (c: CollabVersionCard) => void;
  onEdit?: (c: CollabVersionCard) => void;
  onCopyAgent?: (c: CollabVersionCard) => void;
};

/** 站内卡片流：版本号倒序（服务端顺序），修订挂在原卡下方。按钮按 viewer 与状态显示（见 view-model cardActions）。 */
export function VersionCardFlow({
  groups,
  showAbandoned,
  viewer,
  repoReady,
  busyId,
  ...h
}: FlowHandlers & {
  groups: CardGroup<CollabVersionCard>[];
  showAbandoned: boolean;
  viewer: Viewer;
  repoReady: boolean;
  busyId: string | null;
}) {
  const rows = flattenCards(groups, { showAbandoned });
  return (
    <div className="space-y-3">
      {rows.map(({ card, depth, group }) => {
        const actions = cardActions(card, viewer, { isSeriesCurrentFinal: seriesCurrentFinalId(group) === card.id, repoReady });
        const node = (
          <VersionCard
            card={card}
            depth={depth}
            sourceNumber={findCard(groups, card.sourceFinalId)?.number ?? null}
            mode="member"
            actions={actions}
            busy={busyId === card.id}
            onView={() => h.onView(card)}
            onCommits={() => h.onCommits(card)}
            onSubmit={() => h.onSubmit(card)}
            onReview={() => h.onReview(card)}
            onWithdraw={() => h.onWithdraw(card)}
            onAbandon={() => h.onAbandon(card)}
            onResume={() => h.onResume(card)}
            onAddRevision={() => h.onAddRevision(card)}
            onEdit={h.onEdit ? () => h.onEdit!(card) : undefined}
            onCopyAgent={h.onCopyAgent ? () => h.onCopyAgent!(card) : undefined}
          />
        );
        return depth === 1 ? <RevisionIndent key={card.id}>{node}</RevisionIndent> : <div key={card.id}>{node}</div>;
      })}
    </div>
  );
}
