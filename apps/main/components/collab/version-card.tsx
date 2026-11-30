"use client";

import {
  AlertTriangle,
  ArrowRight,
  Bot,
  ExternalLink,
  GitCommitHorizontal,
  Info,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatRelative } from "@/components/workbench/format";
import { cn } from "@/lib/utils";
import type { DescriptionItem } from "./types";
import {
  cardNotes,
  descriptionTag,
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

/** 版本标题：编号在前（与审核弹窗、提示文案的「V1.1 名称」一致），名称在后。 */
export function VersionTitle({ number, name, className }: { number: string; name: string; className?: string }) {
  return (
    <span className={cn("flex items-baseline gap-2 flex-wrap min-w-0", className)}>
      <span className="font-mono text-[0.87em] font-medium text-ink-500 shrink-0" data-testid="collab-card-number">
        {number}
      </span>
      <span className="break-words min-w-0">{name}</span>
    </span>
  );
}

/** 版本描述：一行一条；「新增：」「优化：」这类前缀显示为标签（见 descriptionTag），没有前缀的条目用小圆点。 */
export function DescriptionList({ items, testId }: { items: readonly DescriptionItem[]; testId?: string }) {
  return (
    <ul className="space-y-1.5 text-[13px] leading-[20px] text-ink-800" data-testid={testId}>
      {items.map((d, i) => {
        const { tag, text } = descriptionTag(d);
        return (
          <li key={i} className="flex items-start gap-2 break-words">
            {tag ? (
              <span
                className="shrink-0 mt-px min-w-[34px] text-center text-[11px] leading-[18px] px-1.5 rounded-[var(--radius-sm)] bg-ink-100 text-ink-600 select-none"
                data-testid="collab-description-tag"
              >
                {tag}
              </span>
            ) : (
              <span className="shrink-0 w-3 flex justify-center" aria-hidden>
                <span className="mt-[8px] w-1 h-1 rounded-full bg-ink-400" />
              </span>
            )}
            <span className="min-w-0">{text}</span>
          </li>
        );
      })}
    </ul>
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
  onEdit?: () => void;
  onCopyAgent?: () => void;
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
  /** 访客：整张卡点进 ?version=<id>（站内是新标签页打开预览） */
  viewHref?: string;
}

/**
 * 版本卡（网页 R1）：编号与名称、状态、目标与描述；站内卡底部是提交记录（左，抽屉）与操作（右），
 * 低频操作（编辑、复制给 Agent、放弃）收进「⋯」；描述为空且可编辑时，卡上直接给「补充描述」。访客卡整张可点，进入该版本。
 * 修订卡以缩进 + 左侧连接线挂在原卡下方，正文与按钮不缩小。
 */
export function VersionCard({ card, depth, sourceNumber, mode, actions, busy, viewHref, ...h }: Props) {
  const view = viewButton(card);
  const notes = cardNotes(card, sourceNumber, mode);
  const isVisitor = mode === "visitor";
  const description = card.description ?? [];
  const visitorLink = isVisitor && view.enabled && viewHref ? viewHref : null;

  return (
    <article
      className={cn(
        "relative border border-ink-200 rounded-[var(--radius-lg)] bg-white",
        card.state === "abandoned" && "bg-ink-50/60",
        visitorLink && "group transition-all duration-150 hover:border-ink-300 hover:shadow-[var(--shadow-sm)]",
      )}
      data-testid="collab-version-card"
      data-version-id={card.id}
      data-kind={card.kind}
      data-depth={depth}
    >
      <div className="px-5 pt-4 pb-4">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className={cn("text-[15px] font-semibold leading-snug", card.state === "abandoned" ? "text-ink-500" : "text-ink-900")}>
              {visitorLink ? (
                // 整卡可点：链接铺满卡片（after 伪元素），保留标题的语义
                <a
                  href={visitorLink}
                  className="after:absolute after:inset-0 after:rounded-[var(--radius-lg)] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ink-900"
                  data-testid="collab-card-view"
                >
                  <VersionTitle number={card.number} name={card.name} />
                </a>
              ) : (
                <VersionTitle number={card.number} name={card.name} />
              )}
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
          <ul className="mt-3 space-y-1.5">
            {notes.map((n) => (
              <NoteLine key={n.testId} note={n} />
            ))}
          </ul>
        ) : null}

        {card.goal ? (
          <p className="mt-3 text-[13px] leading-[20px] text-ink-700 break-words" data-testid="collab-card-goal">
            <span className="text-ink-500">目标：</span>
            {card.goal}
          </p>
        ) : null}

        <div className="mt-2.5">
          {description.length > 0 ? (
            <DescriptionList items={description} testId="collab-card-description" />
          ) : !isVisitor && actions.edit && h.onEdit ? (
            <button
              type="button"
              onClick={h.onEdit}
              disabled={busy}
              className="inline-flex items-center gap-1 text-[13px] text-ink-500 hover:text-ink-900 rounded-[var(--radius-sm)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900"
              data-testid="collab-card-fill-description"
            >
              <Plus size={13} strokeWidth={2.25} />
              补充描述
            </button>
          ) : (
            <p className="text-[13px] text-ink-400">描述待补充</p>
          )}
        </div>

        {isVisitor ? (
          view.enabled ? (
            <ArrowRight
              size={14}
              className="absolute bottom-4 right-4 text-ink-300 group-hover:text-ink-700 group-hover:translate-x-0.5 transition-all"
              aria-hidden
            />
          ) : (
            <p className="mt-3 text-[12px] text-ink-400">{view.hint}</p>
          )
        ) : null}
      </div>

      {!isVisitor ? (
        <footer className="flex items-center justify-between gap-2 flex-wrap border-t border-ink-150 px-5 py-2.5">
          <div className="flex items-center -ml-2.5">
            {h.onCommits ? (
              <Button variant="ghost" size="sm" onClick={h.onCommits} className="text-ink-600" data-testid="collab-card-commits">
                <GitCommitHorizontal size={13} strokeWidth={2.25} />
                提交记录 · <span className="tabular-nums">{card.commitCount ?? 0}</span>
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap justify-end">
            <MemberActions actions={actions} busy={busy} handlers={h} />
            {view.enabled ? (
              <Button variant="secondary" size="sm" onClick={h.onView} data-testid="collab-card-view">
                <ExternalLink size={12} strokeWidth={2.25} />
                查看
              </Button>
            ) : (
              <Button variant="secondary" size="sm" disabled title={view.hint ?? undefined} data-testid="collab-card-view">
                {view.hint}
              </Button>
            )}
            <CardMenu actions={actions} busy={busy} handlers={h} />
          </div>
        </footer>
      ) : null}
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
    </>
  );
}

/** 「⋯」：编辑（草稿；作者，或项目创建者、管理员）、复制给 Agent（该版本的上下文）、放弃。 */
function CardMenu({ actions, busy, handlers: h }: { actions: CardActions; busy?: boolean; handlers: VersionCardHandlers }) {
  const edit = actions.edit && h.onEdit;
  const agent = h.onCopyAgent;
  const abandon = actions.abandon && h.onAbandon;
  if (!edit && !agent && !abandon) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="更多操作" disabled={busy} data-testid="collab-card-menu">
          <MoreHorizontal size={14} strokeWidth={2.25} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[168px]">
        {edit ? (
          <DropdownMenuItem className="gap-2" onSelect={h.onEdit} data-testid="collab-card-edit">
            <Pencil size={13} strokeWidth={2.25} className="text-ink-500" />
            编辑名称、目标与描述
          </DropdownMenuItem>
        ) : null}
        {agent ? (
          <DropdownMenuItem className="gap-2" onSelect={h.onCopyAgent} data-testid="collab-card-copy-agent">
            <Bot size={13} strokeWidth={2.25} className="text-ink-500" />
            复制给 Agent
          </DropdownMenuItem>
        ) : null}
        {abandon ? (
          <>
            {edit || agent ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem destructive className="gap-2" onSelect={h.onAbandon} data-testid="collab-card-abandon">
              <Trash2 size={13} strokeWidth={2.25} />
              放弃版本
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NOTE_CLASS: Record<CardNote["tone"], string> = {
  info: "text-ink-600",
  warning: "px-2.5 py-1.5 rounded-[var(--radius-md)] bg-ink-50 border border-ink-150 text-ink-800",
  danger:
    "px-2.5 py-1.5 rounded-[var(--radius-md)] bg-danger-bg border border-[color:var(--color-danger)]/15 text-[color:var(--color-danger)]",
};

function NoteLine({ note }: { note: CardNote }) {
  const Icon = note.tone === "info" ? Info : AlertTriangle;
  return (
    <li className={cn("flex items-start gap-1.5 text-[12px] leading-[1.5]", NOTE_CLASS[note.tone])} data-testid={note.testId}>
      <Icon size={12} strokeWidth={2.25} className={cn("mt-[3px] shrink-0", note.tone === "warning" && "text-warning")} />
      <span className="break-words min-w-0">{note.text}</span>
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
