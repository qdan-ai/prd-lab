import { GitMerge } from "lucide-react";

/** 协同项目标记（与「G-canvas 仓库」标记同一样式）。 */
export function CollabChip() {
  return (
    <span
      className="shrink-0 inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-[var(--radius-sm)] border text-accent bg-accent-bg border-accent/20"
      title="协同项目：成员各做各的版本，审核通过后成为正式内容"
      data-testid="collab-chip"
    >
      <GitMerge size={9} strokeWidth={2.25} />
      协同项目
    </span>
  );
}
