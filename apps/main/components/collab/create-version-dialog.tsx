"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { collabApi } from "@/lib/api-client";
import { collabErrorText, parseDescriptionText } from "./view-model";

export type CreateVersionTarget =
  | { kind: "primary" }
  /** 修订：起点为该系列当前定稿 */
  | { kind: "revision"; source: { id: string; number: string; name: string }; suggestedNumber: string };

interface Props {
  projectId: string;
  target: CreateVersionTarget | null;
  onClose: () => void;
  onCreated?: (versionId: string) => void;
}

export const TEXTAREA_CLASS =
  "w-full px-3 py-2 text-sm rounded-[var(--radius-md)] bg-white text-ink-900 border border-ink-200 placeholder:text-ink-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 resize-y";

export const DESCRIPTION_PLACEHOLDER = "一行一条；「新增：」「优化：」这样的前缀会显示成标签\n新增：验证码登录，包含校验与失败重试提示";

/** 「新建版本」：名称、编号、目标、描述。修订变体显示「修订自 V1.3」，编号默认建议 V1.3.1。 */
export function CreateVersionDialog({ projectId, target, onClose, onCreated }: Props) {
  const open = target !== null;
  const isRevision = target?.kind === "revision";
  const [name, setName] = useState("");
  const [number, setNumber] = useState("");
  const [goal, setGoal] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!target) return;
    setName("");
    setNumber(target.kind === "revision" ? target.suggestedNumber : "");
    setGoal("");
    setDescription("");
    setError(null);
    setPending(false);
  }, [target]);

  const canSubmit = !pending && name.trim().length > 0 && number.trim().length > 0;

  async function submit() {
    if (!canSubmit || !target) return;
    setPending(true);
    setError(null);
    try {
      const items = parseDescriptionText(description);
      const { version } = await collabApi.createVersion(projectId, {
        name: name.trim(),
        number: number.trim(),
        ...(goal.trim() ? { goal: goal.trim() } : {}),
        ...(items.length > 0 ? { description: items } : {}),
        ...(target.kind === "revision" ? { sourceFinalId: target.source.id } : {}),
      });
      toast.success(isRevision ? `修订 ${number.trim()} 已建` : `版本 ${number.trim()} 已建`);
      onCreated?.(version.id);
      onClose();
    } catch (e) {
      setError(collabErrorText(e));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="w-[520px] max-w-[calc(100vw-32px)] p-0 flex flex-col" data-testid="collab-create-version-dialog">
        <div className="px-6 pt-6 pb-5 border-b border-ink-150">
          <DialogTitle className="text-[16px]">{isRevision ? "新增修订" : "新建版本"}</DialogTitle>
          <DialogDescription className="text-[13px]">
            {target?.kind === "revision" ? (
              <span data-testid="collab-create-source">
                修订自 {target.source.number}（{target.source.name}）：基于该定稿订正，不随新版更新
              </span>
            ) : (
              "从当前正式内容起步；之后在 G-canvas、编辑器或 Agent 里提交方案到这个版本"
            )}
          </DialogDescription>
        </div>
        <form
          className="px-6 py-5 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field label="名称">
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isRevision ? "如：登录提示修订" : "如：账号登录改版"}
              maxLength={255}
              data-testid="collab-create-name"
            />
          </Field>
          <Field label="编号" hint="项目内唯一（不区分大小写），不能含 /">
            <Input
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder="如：V1.3"
              maxLength={128}
              className="font-mono"
              data-testid="collab-create-number"
            />
          </Field>
          <Field label="目标">
            <Input
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="这一期要做成什么"
              maxLength={5000}
              data-testid="collab-create-goal"
            />
          </Field>
          <Field label="描述">
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={DESCRIPTION_PLACEHOLDER}
              rows={4}
              className={TEXTAREA_CLASS}
              data-testid="collab-create-description"
            />
          </Field>
          {error ? (
            <p className="text-[12px] text-[color:var(--color-danger)]" role="alert" data-testid="collab-create-error">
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
            onClick={() => void submit()}
            disabled={!canSubmit}
            className="min-w-[88px]"
            data-testid="collab-create-submit"
          >
            {pending ? "创建中..." : "创建"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <div className="flex items-baseline justify-between gap-2 mb-1.5">
        <span className="text-[12px] text-ink-700 font-medium">{label}</span>
        {hint ? <span className="text-[11px] text-ink-400">{hint}</span> : null}
      </div>
      {children}
    </label>
  );
}
