"use client";

import Link from "next/link";
import { useWorkbenchSearchStore } from "./search-store";
import type { TeamScopeBadge, WorkbenchSort, WorkbenchTab } from "./types";

export type { WorkbenchTab } from "./types";

interface Props {
  active: WorkbenchTab;
  mineCount: number;
  teamCount: number;
  initialSort?: WorkbenchSort;
  syncKey?: string;
  teamScopeBadge?: TeamScopeBadge | null;
}

export function WorkbenchTabs({
  active,
  mineCount,
  teamCount,
  initialSort = "updated",
  syncKey = "",
  teamScopeBadge = null,
}: Props) {
  const storeSyncKey = useWorkbenchSearchStore((s) => s.syncKey);
  const storeSort = useWorkbenchSearchStore((s) => s.sort);
  const clearForTabSwitch = useWorkbenchSearchStore((s) => s.clearForTabSwitch);

  const activeSort = syncKey && storeSyncKey === syncKey ? storeSort : initialSort;
  const sortSuffix = activeSort === "created" ? "&sort=created" : "";

  const handleSwitch = (target: WorkbenchTab) => {
    if (target !== active) {
      clearForTabSwitch();
    }
  };

  return (
    <div className="flex items-center gap-6" role="tablist">
      <TabLink
        href={`/projects?tab=mine${sortSuffix}`}
        active={active === "mine"}
        label="我的项目"
        count={mineCount}
        onClick={() => handleSwitch("mine")}
        testId="workbench-tab-mine"
      />
      <TabLink
        href={`/projects?tab=team${sortSuffix}`}
        active={active === "team"}
        label="团队项目"
        count={teamCount}
        badge={teamScopeBadge}
        onClick={() => handleSwitch("team")}
        testId="workbench-tab-team"
      />
    </div>
  );
}

interface TabLinkProps {
  href: string;
  active: boolean;
  label: string;
  count: number;
  badge?: TeamScopeBadge | null;
  onClick: () => void;
  testId: string;
}

function TabLink({ href, active, label, count, badge, onClick, testId }: TabLinkProps) {
  return (
    <Link
      href={href}
      role="tab"
      aria-selected={active}
      scroll={false}
      onClick={onClick}
      className={`relative inline-flex items-center gap-1.5 pb-2.5 text-[14px] font-medium select-none
        transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 rounded-[var(--radius-sm)]
        ${
          active
            ? "text-ink-900 after:absolute after:left-0 after:right-0 after:-bottom-px after:h-[2px] after:bg-ink-900"
            : "text-ink-500 hover:text-ink-700"
        }`}
      data-testid={testId}
      data-active={active ? "true" : "false"}
    >
      <span>{label}</span>
      <span className="text-[11px] tabular-nums text-ink-400">{count}</span>
      {badge ? (
        <span
          className={`text-[10.5px] leading-4 px-1.5 rounded-full border font-medium max-w-[112px] truncate ${
            badge.tone === "accent"
              ? "bg-[color:var(--color-accent-bg)] text-[color:var(--color-accent)] border-[color:var(--color-accent)]/20"
              : "bg-ink-100 text-ink-600 border-ink-200"
          }`}
          title={badge.label}
        >
          {badge.label}
        </span>
      ) : null}
    </Link>
  );
}
