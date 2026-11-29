"use client";

import { AlertTriangle, ExternalLink, GitCommitHorizontal, Info, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatRelative } from "@/components/workbench/format";
import { cn } from "@/lib/utils";
import {
  cardNotes,
  stateView,
  viewButton,
  type CardActions,
  type CardLike,
  type CardNote,
  type StateTone,
} from "./view-model";

const TONE_CLASS: Record<StateTone, string> = {
  neutral: "text-ink-700 bg-ink-100 border-ink-200",
  warning: "text-accent bg-accent-bg border-accent/20",
  success: "text-success bg-success-bg border-success/20",
  muted: "text-ink-400 bg-white border-ink-200",
};

export function StateBadge({ state }: { state: CardLike["state"] }) {
  const v = stateView(state);
  return (
    <span
      className={cn(
        "shrink-0 inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded-[var(--radius-sm)] border",
        TONE_CLASS[v.tone],
      )}
      data-testid="collab-card-state"
      data-state={state}
    >
      {v.processing ? <Loader2 size={10} strokeWidth={2.25} className="animate-spin" /> : null}
      {v.label}
    </span>
  );
}

export type VersionCardHandlers = {
  onView?: () => void;
  onCommits?: () => void;
  onSubmit?: () => void;
  onWithdraw?: () => void;
  onAbandon?: () => void;
  onResume?: () => void;
  onReview?: () => void;
  onAddRevision?: () => void;
};

interface Props extends VersionCardHandlers {
  card: CardLike;
  /** 0 = 主版本卡；1 = 挂在原卡下的修订卡 */
  depth: 0 | 1;
  /** 修订来源的编号（修订卡显示「修订自 V1.3」） */
  sourceNumber: string | null;
  /** member = 站内（含 team 非成员）；visitor = 分享链接访客：不显示提交记录、作者、退回原因与任何操作 */
  mode: "member" | "visitor";
  actions: CardActions;
  busy?: boolean;
  /** 访客：「查看」跳到 ?version=<id>（站内是新标签页打开预览） */
  viewHref?: string;
}

/**
 * 版本卡（网页 R1）：名称、编号、状态、无序版本描述、提交记录（左下，抽屉）与「查看」（右下）。
 * 修订卡以缩进 + 左侧连接线挂在原卡下方，正文与按钮不缩小。
 */
export function VersionCard({ card, depth, sourceNumber, mode, actions, busy, viewHref, ...h }: Props) {
  const view = viewButton(card);
  const notes = cardNotes(card, sourceNumber, mode);
  const isVisitor = mode === "visitor";
  const description = card.description ?? [];

  return (
    <article
      className={cn(
        "border border-ink-200 rounded-[var(--radius-lg)] bg-white p-5",
        card.state === "abandoned" && "bg-ink-50/60",
      )}
      data-testid="collab-version-card"
      data-version-id={card.id}
      data-kind={card.kind}
      data-depth={depth}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold text-ink-900 leading-snug break-words">
            {card.name}
            <span className="ml-2 font-mono text-[12px] font-normal text-ink-500" data-testid="collab-card-number">
              {card.number}
            </span>
          </h3>
          <p className="text-[12px] text-ink-500 mt-1 tabular-nums">
            {!isVisitor && card.author ? (
              <>
                <span data-testid="collab-card-author">{card.author.name}</span>
                <span className="text-ink-300 mx-1.5">·</span>
              </>
            ) : null}
            {card.state === "final" && card.finalizedAt ? (
              <span suppressHydrationWarning>定稿于 {formatRelative(card.finalizedAt)}</span>
            ) : (
              <span suppressHydrationWarning>更新于 {formatRelative(card.updatedAt)}</span>
            )}
          </p>
        </div>
        <StateBadge state={card.state} />
      </header>

      {notes.length > 0 ? (
        <ul className="mt-3 space-y-1">
          {notes.map((n) => (
            <NoteLine key={n.testId} note={n} />
          ))}
        </ul>
      ) : null}

      {card.goal ? (
        <p className="mt-3 text-[13px] text-ink-700 break-words" data-testid="collab-card-goal">
          <span className="text-ink-500">目标：</span>
          {card.goal}
        </p>
      ) : null}

      {description.length > 0 ? (
        <ul className="mt-3 list-disc pl-5 space-y-1 text-[13px] text-ink-800" data-testid="collab-card-description">
          {description.map((d, i) => (
            <li key={i} className="break-words">
              {d.kind ? <span className="text-ink-500">{d.kind}：</span> : null}
              {d.text}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[13px] text-ink-400">描述待补充</p>
      )}

      <footer className="mt-4 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          {!isVisitor && h.onCommits ? (
            <Button variant="ghost" size="sm" onClick={h.onCommits} data-testid="collab-card-commits">
              <GitCommitHorizontal size={13} strokeWidth={2.25} />
              提交记录 · <span className="tabular-nums">{card.commitCount ?? 0}</span>
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5 flex-wrap justify-end">
          {!isVisitor ? <MemberActions actions={actions} busy={busy} handlers={h} /> : null}
          {view.enabled ? (
            viewHref ? (
              <Button variant="secondary" size="sm" asChild>
                <a href={viewHref} data-testid="collab-card-view">
                  查看
                </a>
              </Button>
            ) : (
              <Button variant="secondary" size="sm" onClick={h.onView} data-testid="collab-card-view">
                <ExternalLink size={12} strokeWidth={2.25} />
                查看
              </Button>
            )
          ) : (
            <Button variant="secondary" size="sm" disabled title={view.hint ?? undefined} data-testid="collab-card-view">
              {view.hint}
            </Button>
          )}
        </div>
      </footer>
    </article>
  );
}

function MemberActions({ actions, busy, handlers: h }: { actions: CardActions; busy?: boolean; handlers: VersionCardHandlers }) {
  return (
    <>
      {actions.review ? (
        <Button variant="primary" size="sm" onClick={h.onReview} disabled={busy} data-testid="collab-card-review">
          审核
        </Button>
      ) : null}
      {actions.submit ? (
        <Button variant="primary" size="sm" onClick={h.onSubmit} disabled={busy} data-testid="collab-card-submit">
          {actions.submit}
        </Button>
      ) : null}
      {actions.withdraw ? (
        <Button variant="secondary" size="sm" onClick={h.onWithdraw} disabled={busy} data-testid="collab-card-withdraw">
          撤回
        </Button>
      ) : null}
      {actions.addRevision ? (
        <Button variant="secondary" size="sm" onClick={h.onAddRevision} disabled={busy} data-testid="collab-card-add-revision">
          新增修订
        </Button>
      ) : null}
      {actions.resume ? (
        <Button variant="secondary" size="sm" onClick={h.onResume} disabled={busy} data-testid="collab-card-resume">
          恢复为草稿
        </Button>
      ) : null}
      {actions.abandon ? (
        <Button variant="ghost" size="sm" onClick={h.onAbandon} disabled={busy} data-testid="collab-card-abandon">
          放弃
        </Button>
      ) : null}
    </>
  );
}

function NoteLine({ note }: { note: CardNote }) {
  const Icon = note.tone === "info" ? Info : AlertTriangle;
  return (
    <li
      className={cn(
        "flex items-start gap-1.5 text-[12px] leading-[1.5]",
        note.tone === "info" && "text-ink-600",
        note.tone === "warning" && "text-ink-800",
        note.tone === "danger" && "text-[color:var(--color-danger)]",
      )}
      data-testid={note.testId}
    >
      <Icon
        size={12}
        strokeWidth={2.25}
        className={cn("mt-[3px] shrink-0", note.tone === "warning" && "text-warning")}
      />
      <span className="break-words">{note.text}</span>
    </li>
  );
}

/** 卡片流：修订卡以缩进 + 左侧连接线挂在原卡下方。 */
export function RevisionIndent({ children }: { children: React.ReactNode }) {
  return (
    <div className="ml-6 pl-4 border-l-2 border-ink-200" data-testid="collab-revision-indent">
      {children}
    </div>
  );
}
