"use client";

import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { CheckCircle2, AlertTriangle, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatRelative } from "@/components/workbench/format";
import { apiFetch, collabApi, collabKeys } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { DESCRIPTION_PLACEHOLDER } from "./create-version-dialog";
import { DescriptionList } from "./version-card";
import type {
  ActionResponse,
  CollabVersionCard,
  CommitsResponse,
  DiffApiResponse,
  DiffEntry,
  IndexReport,
  VersionDetailResponse,
} from "./types";
import { collabErrorText, formatDescriptionText, parseDescriptionText } from "./view-model";

const silentGet = <T,>(url: string) => apiFetch<T>(url, undefined, { silent: true });

function newOpId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 这些失败意味着版本已被服务端改回草稿或状态已变：提示后关窗，卡片随刷新更新。 */
const STATE_MOVED = new Set([
  "behind_target",
  "maint_contaminated",
  "index_invalid",
  "state_changed",
  "version_not_draft",
  "version_pending",
  "version_finalizing",
]);

function errorCode(e: unknown): string | undefined {
  return (e as { error_code?: string } | null)?.error_code;
}

const DIALOG_FOOTER =
  "flex justify-end gap-2 px-6 py-4 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]";
const TEXTAREA =
  "w-full px-3 py-2 text-sm rounded-[var(--radius-md)] bg-white text-ink-900 border border-ink-200 placeholder:text-ink-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 resize-y";

// ---------------- 申请定稿 ----------------

/**
 * 申请定稿：作者确认最终描述（重新总结、去重，不追加第二份）后提交。
 * 创建者自己的版本免审，直接定稿。申请时附带 AGENTS.md 索引检查结果（只提示）。
 */
export function SubmitDialog({
  projectId,
  card,
  selfFinalize,
  onClose,
}: {
  projectId: string;
  card: CollabVersionCard | null;
  /** 创建者自己的版本：申请即定稿 */
  selfFinalize: boolean;
  onClose: () => void;
}) {
  const open = card !== null;
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<IndexReport | null>(null);
  // 同一次打开用同一个 opId：网络重试不会重复定稿
  const opId = useMemo(() => (card ? newOpId() : ""), [card]);

  useEffect(() => {
    if (!card) return;
    setText(formatDescriptionText(card.description ?? []));
    setPending(false);
    setError(null);
    setReport(null);
  }, [card]);

  const items = parseDescriptionText(text);
  const canSubmit = !pending && items.length > 0 && !report;

  async function submit() {
    if (!card || !canSubmit) return;
    setPending(true);
    setError(null);
    try {
      const res = await collabApi.action<ActionResponse>(projectId, card.id, "submit", {
        description: items,
        expectedRev: card.rev,
        opId,
      });
      if (res.result === "final") {
        toast.success(`${card.number} 已定稿`);
        onClose();
      } else if (res.result === "executing") {
        toast.message("定稿处理中，完成后卡片自动更新");
        onClose();
      } else if (res.indexReport && !res.indexReport.ok) {
        // 已进入待审核；索引问题只提示，留在窗内给作者看清
        toast.success("已申请定稿，等待项目创建者审核");
        setReport(res.indexReport);
      } else {
        toast.success("已申请定稿，等待项目创建者审核");
        onClose();
      }
    } catch (e) {
      const msg = collabErrorText(e);
      if (STATE_MOVED.has(errorCode(e) ?? "")) {
        toast.error(msg);
        onClose();
      } else {
        setError(msg);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="w-[560px] max-w-[calc(100vw-32px)] p-0 flex flex-col" data-testid="collab-submit-dialog">
        <div className="px-6 pt-6 pb-5 border-b border-ink-150">
          <DialogTitle className="text-[16px]">
            {selfFinalize ? "定稿" : "申请定稿"} {card?.number}
          </DialogTitle>
          <DialogDescription className="text-[13px]">
            {selfFinalize
              ? "你是项目创建者，自己的版本免审：确认后直接定稿，成为正式内容。"
              : "申请后版本内容冻结，进入待审核；需要再改时先撤回。"}
          </DialogDescription>
        </div>
        <div className="px-6 py-5 space-y-3">
          <div className="text-[12px] text-ink-700 font-medium">最终描述</div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={6}
            placeholder={DESCRIPTION_PLACEHOLDER}
            disabled={pending || !!report}
            className={TEXTAREA}
            data-testid="collab-submit-description"
          />
          <p className="text-[12px] text-ink-500">对最终内容重新总结、合并重复表达；定稿后描述随内容固定，不再修改。</p>
          {report ? <IndexReportView report={report} /> : null}
          {error ? (
            <p className="text-[12px] text-[color:var(--color-danger)]" role="alert" data-testid="collab-submit-error">
              {error}
            </p>
          ) : null}
        </div>
        <div className={DIALOG_FOOTER}>
          {report ? (
            <Button variant="primary" size="md" onClick={onClose} data-testid="collab-submit-done">
              知道了
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="md" onClick={onClose} disabled={pending}>
                取消
              </Button>
              <Button
                variant="primary"
                size="md"
                onClick={() => void submit()}
                disabled={!canSubmit}
                className="min-w-[96px]"
                data-testid="collab-submit-confirm"
              >
                {pending ? "提交中..." : selfFinalize ? "确认定稿" : "申请定稿"}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- 审核（仅项目创建者） ----------------

/** 审核：看冻结描述、与目标线的差异、索引检查，选择通过或退回（填原因）。 */
export function ReviewDialog({
  projectId,
  card,
  onClose,
}: {
  projectId: string;
  card: CollabVersionCard | null;
  onClose: () => void;
}) {
  const open = card !== null;
  const [view, setView] = useState<"main" | "return">("main");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opId = useMemo(() => (card ? newOpId() : ""), [card]);

  useEffect(() => {
    if (!card) return;
    setView("main");
    setReason("");
    setPending(false);
    setError(null);
  }, [card]);

  const { data: detail } = useSWR<VersionDetailResponse>(card ? collabKeys.version(card.id) : null, silentGet);
  const { data: diff, error: diffError } = useSWR<DiffApiResponse>(card ? collabKeys.diff(card.id) : null, silentGet);
  const current = detail?.version ?? card;

  async function run(action: "approve" | "return") {
    if (!card || !current) return;
    setPending(true);
    setError(null);
    try {
      if (action === "approve") {
        const res = await collabApi.action<ActionResponse>(projectId, card.id, "approve", {
          opId,
          expectedRev: current.rev,
        });
        if (res.result === "executing") toast.message("定稿处理中，完成后卡片自动更新");
        else toast.success(`${card.number} 已定稿`);
      } else {
        await collabApi.action<ActionResponse>(projectId, card.id, "return", {
          reason: reason.trim(),
          expectedRev: current.rev,
        });
        toast.success(`已退回 ${card.number}`);
      }
      onClose();
    } catch (e) {
      const msg = collabErrorText(e);
      if (STATE_MOVED.has(errorCode(e) ?? "")) {
        toast.error(action === "approve" ? `没有定稿：${msg}；版本已退回草稿` : msg);
        onClose();
      } else {
        setError(msg);
      }
    } finally {
      setPending(false);
    }
  }

  const description = current?.description ?? [];

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent
        className="w-[640px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-64px)] p-0 flex flex-col"
        data-testid="collab-review-dialog"
      >
        <div className="px-6 pt-6 pb-5 border-b border-ink-150 shrink-0">
          <DialogTitle className="text-[16px]">
            审核 {card?.number} {card?.name}
          </DialogTitle>
          <DialogDescription className="text-[13px]">
            {card?.author.name} 申请定稿。通过后成为正式内容并封版；退回后版本回到草稿。
          </DialogDescription>
        </div>

        {view === "main" ? (
          <div className="px-6 py-5 space-y-5 overflow-y-auto">
            <section>
              <h4 className="text-[12px] text-ink-700 font-medium mb-1.5">版本描述</h4>
              {description.length > 0 ? (
                <DescriptionList items={description} testId="collab-review-description" />
              ) : (
                <p className="text-[13px] text-ink-400">描述待补充</p>
              )}
            </section>
            <section>
              <h4 className="text-[12px] text-ink-700 font-medium mb-1.5">
                与{detail?.targetRef === "refs/heads/main" || !detail ? "正式内容" : "维护线"}的差异
                {diff ? <span className="text-ink-500 font-normal tabular-nums"> · {diff.files.length} 个文件</span> : null}
              </h4>
              {diffError ? (
                <p className="text-[13px] text-ink-500">差异没有加载出来</p>
              ) : !diff ? (
                <p className="text-[13px] text-ink-500">加载中...</p>
              ) : (
                <DiffList files={diff.files} />
              )}
            </section>
            <section>
              <h4 className="text-[12px] text-ink-700 font-medium mb-1.5">项目索引检查</h4>
              {detail ? (
                detail.indexReport ? (
                  <IndexReportView report={detail.indexReport} />
                ) : (
                  <p className="text-[13px] text-ink-500">没有检查结果</p>
                )
              ) : (
                <p className="text-[13px] text-ink-500">加载中...</p>
              )}
            </section>
            {error ? (
              <p className="text-[12px] text-[color:var(--color-danger)]" role="alert" data-testid="collab-review-error">
                {error}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="px-6 py-5 space-y-2">
            <div className="text-[12px] text-ink-700 font-medium">退回原因</div>
            <textarea
              autoFocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={4}
              maxLength={2000}
              placeholder="告诉作者需要改什么，作者会在卡片上看到"
              className={TEXTAREA}
              data-testid="collab-review-reason"
            />
            {error ? (
              <p className="text-[12px] text-[color:var(--color-danger)]" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        )}

        <div className={cn(DIALOG_FOOTER, "shrink-0")}>
          {view === "main" ? (
            <>
              <Button variant="ghost" size="md" onClick={onClose} disabled={pending}>
                取消
              </Button>
              <Button variant="secondary" size="md" onClick={() => setView("return")} disabled={pending} data-testid="collab-review-return">
                退回
              </Button>
              <Button
                variant="primary"
                size="md"
                onClick={() => void run("approve")}
                disabled={pending || !detail}
                className="min-w-[88px]"
                data-testid="collab-review-approve"
              >
                {pending ? "处理中..." : "通过"}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" size="md" onClick={() => setView("main")} disabled={pending}>
                返回
              </Button>
              <Button
                variant="danger"
                size="md"
                onClick={() => void run("return")}
                disabled={pending || !reason.trim()}
                className="min-w-[88px]"
                data-testid="collab-review-return-confirm"
              >
                {pending ? "退回中..." : "确认退回"}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

const DIFF_LABEL: Record<DiffEntry["status"], string> = { added: "新增", modified: "修改", deleted: "删除", renamed: "改名" };
const DIFF_TONE: Record<DiffEntry["status"], string> = {
  added: "text-success bg-success-bg",
  modified: "text-ink-600 bg-ink-100",
  deleted: "text-[color:var(--color-danger)] bg-danger-bg",
  renamed: "text-ink-600 bg-ink-100",
};

export function DiffList({ files }: { files: DiffEntry[] }) {
  if (files.length === 0) return <p className="text-[13px] text-ink-500">没有文件变化</p>;
  return (
    <ul className="border border-ink-200 rounded-[var(--radius-md)] divide-y divide-ink-150 max-h-[240px] overflow-y-auto" data-testid="collab-diff-list">
      {files.map((f) => (
        <li key={`${f.status}:${f.path}`} className="flex items-center gap-2.5 px-3 py-2 text-[12px]">
          <span className={cn("shrink-0 text-[11px] leading-[18px] px-1.5 rounded-[var(--radius-sm)]", DIFF_TONE[f.status])}>
            {DIFF_LABEL[f.status]}
          </span>
          <span className="flex-1 min-w-0 font-mono text-ink-900 break-all">
            {f.oldPath ? `${f.oldPath} → ` : ""}
            {f.path}
          </span>
          <span className="shrink-0 tabular-nums font-mono text-[11px] text-ink-500">
            {f.additions === null ? (
              "二进制"
            ) : (
              <>
                <span className={f.additions > 0 ? "text-success" : undefined}>+{f.additions}</span>{" "}
                <span className={(f.deletions ?? 0) > 0 ? "text-[color:var(--color-danger)]" : undefined}>−{f.deletions ?? 0}</span>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function IndexReportView({ report }: { report: IndexReport }) {
  if (report.ok) {
    return (
      <p className="flex items-center gap-1.5 text-[13px] text-success" data-testid="collab-index-ok">
        <CheckCircle2 size={13} strokeWidth={2.25} />
        AGENTS.md 项目索引检查通过
      </p>
    );
  }
  return (
    <div className="space-y-1" data-testid="collab-index-problems">
      <p className="flex items-center gap-1.5 text-[13px] text-ink-800">
        <AlertTriangle size={13} strokeWidth={2.25} className="text-warning" />
        AGENTS.md 项目索引有 {report.problems.length} 处问题（通过审核时不合格会退回）
      </p>
      <ul className="list-disc pl-5 text-[12px] text-ink-600 space-y-0.5">
        {report.problems.map((p, i) => (
          <li key={i}>
            {p.message}
            {p.path ? <span className="font-mono text-ink-500">（{p.path}）</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------- 提交记录抽屉 ----------------

/** 提交记录：右侧抽屉，记录由新到旧；点哪张卡只显示哪张卡的记录。 */
export function CommitsDrawer({ card, onClose }: { card: Pick<CollabVersionCard, "id" | "name" | "number"> | null; onClose: () => void }) {
  const { data, error } = useSWR<CommitsResponse>(card ? collabKeys.commits(card.id) : null, silentGet);
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => setExpanded(null), [card]);

  return (
    <Dialog open={card !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="left-auto right-0 top-0 translate-x-0 translate-y-0 h-full w-[400px] max-w-[100vw] rounded-none border-y-0 border-r-0 p-0 flex flex-col"
        data-testid="collab-commits-drawer"
      >
        <div className="px-5 pt-5 pb-4 border-b border-ink-150 shrink-0">
          <DialogTitle className="text-[15px]">提交记录</DialogTitle>
          <DialogDescription className="text-[12px]">
            <span className="font-mono">{card?.number}</span> {card?.name}
          </DialogDescription>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {error ? (
            <p className="text-[13px] text-ink-500 py-6 text-center">提交记录没有加载出来</p>
          ) : !data ? (
            <p className="text-[13px] text-ink-500 py-6 text-center">加载中...</p>
          ) : data.commits.length === 0 ? (
            <p className="text-[13px] text-ink-500 py-6 text-center">还没有提交</p>
          ) : (
            <ul className="divide-y divide-ink-150">
              {data.commits.map((c) => (
                <li key={c.oid} className="py-3" data-testid="collab-commit-row">
                  <button
                    type="button"
                    className="w-full flex items-start gap-1.5 text-left text-[13px] font-medium text-ink-900 break-words disabled:cursor-default enabled:hover:text-ink-700"
                    disabled={!c.body.trim()}
                    onClick={() => setExpanded(expanded === c.oid ? null : c.oid)}
                    aria-expanded={c.body.trim() ? expanded === c.oid : undefined}
                  >
                    <span className="min-w-0 flex-1">{c.subject}</span>
                    {c.body.trim() ? (
                      <ChevronRight
                        size={13}
                        strokeWidth={2.25}
                        className={cn("mt-[3px] shrink-0 text-ink-400 transition-transform", expanded === c.oid && "rotate-90")}
                      />
                    ) : null}
                  </button>
                  <div className="mt-1 text-[12px] text-ink-500 tabular-nums">
                    {c.authorName}
                    <span className="text-ink-300 mx-1.5">·</span>
                    <span suppressHydrationWarning>{formatRelative(c.committedAt)}</span>
                    <span className="text-ink-300 mx-1.5">·</span>
                    <span className="font-mono">{c.oid.slice(0, 7)}</span>
                  </div>
                  {expanded === c.oid && c.body.trim() ? (
                    <pre className="mt-2 px-3 py-2 rounded-[var(--radius-md)] bg-ink-50 text-[12px] text-ink-600 whitespace-pre-wrap break-words font-sans">
                      {c.body.trim()}
                    </pre>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {data?.truncated ? <p className="text-[12px] text-ink-400 py-2 text-center">只显示最近的记录</p> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- 通用确认 ----------------

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  danger,
  pending,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="w-[440px] max-w-[calc(100vw-32px)] p-0 flex flex-col" data-testid="collab-confirm-dialog">
        <div className="px-6 pt-6 pb-5">
          <DialogTitle className="text-[16px]">{title}</DialogTitle>
          <DialogDescription className="text-[13px] mt-1">{body}</DialogDescription>
        </div>
        <div className={DIALOG_FOOTER}>
          <Button variant="ghost" size="md" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            size="md"
            onClick={onConfirm}
            disabled={pending}
            className="min-w-[72px]"
            data-testid="collab-confirm-ok"
          >
            {pending ? "处理中..." : confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
