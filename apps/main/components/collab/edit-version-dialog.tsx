"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { collabApi } from "@/lib/api-client";
import { DESCRIPTION_PLACEHOLDER, Field, TEXTAREA_CLASS } from "./create-version-dialog";
import type { CollabVersionCard } from "./types";
import { collabErrorText, formatDescriptionText, parseDescriptionText } from "./view-model";

/** 这些失败说明版本已不是可编辑的草稿：提示后关窗，卡片随刷新更新。 */
const STATE_MOVED = new Set(["state_changed", "version_not_draft", "version_pending", "version_finalizing"]);

/**
 * 编辑版本信息：名称、目标、描述（仅草稿；作者，或项目创建者、管理员；编号不可改）。
 * 走 PATCH /versions/:vid，带 expectedRev 防覆盖他人改动。
 */
export function EditVersionDialog({
  projectId,
  card,
  currentUserId,
  onClose,
}: {
  projectId: string;
  card: CollabVersionCard | null;
  currentUserId: string;
  onClose: () => void;
}) {
  const open = card !== null;
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!card) return;
    setName(card.name);
    setGoal(card.goal ?? "");
    setDescription(formatDescriptionText(card.description ?? []));
    setError(null);
    setPending(false);
  }, [card]);

  const initialDescription = card ? formatDescriptionText(card.description ?? []) : "";
  const dirty =
    !!card &&
    (name.trim() !== card.name ||
      goal.trim() !== (card.goal ?? "") ||
      formatDescriptionText(parseDescriptionText(description)) !== initialDescription);
  const canSave = !pending && name.trim().length > 0 && dirty;

  async function save() {
    if (!card || !canSave) return;
    setPending(true);
    setError(null);
    try {
      await collabApi.patchVersion(projectId, card.id, {
        name: name.trim(),
        goal: goal.trim(),
        description: parseDescriptionText(description),
        expectedRev: card.rev,
      });
      toast.success(`已保存 ${card.number}`);
      onClose();
    } catch (e) {
      const msg = collabErrorText(e);
      if (STATE_MOVED.has((e as { error_code?: string } | null)?.error_code ?? "")) {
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
      <DialogContent
        className="w-[520px] max-w-[calc(100vw-32px)] p-0 flex flex-col"
        data-testid="collab-edit-version-dialog"
        // 打开时光标落在描述末尾（多半是来改描述的），不选中名称，免得一按键就覆盖
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const el = descriptionRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
          }
        }}
      >
        <div className="px-6 pt-6 pb-5 border-b border-ink-150">
          <DialogTitle className="text-[16px]">
            编辑 <span className="font-mono">{card?.number}</span>
          </DialogTitle>
          <DialogDescription className="text-[13px]">
            {card && card.author.id !== currentUserId ? (
              <span data-testid="collab-edit-others">
                这是 {card.author.name} 的版本，保存后作者会看到你的修改。编号创建后不能改。
              </span>
            ) : (
              "草稿可以随时修改；编号创建后不能改。"
            )}
          </DialogDescription>
        </div>
        <form
          className="px-6 py-5 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label="名称">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={255} data-testid="collab-edit-name" />
          </Field>
          <Field label="目标">
            <Input
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="这一期要做成什么"
              maxLength={5000}
              data-testid="collab-edit-goal"
            />
          </Field>
          <Field label="描述">
            <textarea
              ref={descriptionRef}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={DESCRIPTION_PLACEHOLDER}
              rows={6}
              className={TEXTAREA_CLASS}
              data-testid="collab-edit-description"
            />
          </Field>
          {error ? (
            <p className="text-[12px] text-[color:var(--color-danger)]" role="alert" data-testid="collab-edit-error">
              {error}
            </p>
          ) : null}
        </form>
        <div className="flex justify-end gap-2 px-6 py-4 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
          <Button variant="ghost" size="md" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={() => void save()}
            disabled={!canSave}
            className="min-w-[88px]"
            data-testid="collab-edit-save"
          >
            {pending ? "保存中..." : "保存"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
