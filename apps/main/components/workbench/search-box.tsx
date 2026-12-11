"use client";

import { useRef } from "react";
import { ArrowUpDown, Search, X } from "lucide-react";
import { SelectPopover, type SelectPopoverOption } from "@/components/ui/select-popover";
import { useWorkbenchSearchStore } from "./search-store";
import { buildWorkbenchUrl, type WorkbenchSort, type WorkbenchTab } from "./types";

interface Props {
  tab?: WorkbenchTab;
  initialSort?: WorkbenchSort;
  initialDept?: string;
  initialOwner?: string;
  syncKey?: string;
}

const SORT_OPTIONS: readonly SelectPopoverOption[] = [
  { value: "updated", label: "最近更新", testId: "workbench-sort-option-updated" },
  { value: "created", label: "最新创建", testId: "workbench-sort-option-created" },
];

export function WorkbenchSearchBox({
  tab = "mine",
  initialSort = "updated",
  initialDept = "",
  initialOwner = "",
  syncKey = "",
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const query = useWorkbenchSearchStore((s) => s.query);
  const setQuery = useWorkbenchSearchStore((s) => s.setQuery);
  const storeSyncKey = useWorkbenchSearchStore((s) => s.syncKey);
  const storeSort = useWorkbenchSearchStore((s) => s.sort);
  const updateFilters = useWorkbenchSearchStore((s) => s.updateFilters);

  const activeSort: WorkbenchSort =
    syncKey && storeSyncKey === syncKey ? storeSort : initialSort;

  function handleSortChange(nextSort: WorkbenchSort) {
    const merged = updateFilters(
      syncKey,
      { sort: nextSort },
      { sort: initialSort, dept: initialDept, owner: initialOwner },
    );
    if (typeof window !== "undefined") {
      const nextUrl = buildWorkbenchUrl({
        tab,
        dept: tab === "team" ? merged.dept : "",
        owner: tab === "team" ? merged.owner : "",
        sort: merged.sort,
      });
      window.history.replaceState(null, "", nextUrl);
    }
  }

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <SelectPopover
        value={activeSort}
        options={SORT_OPTIONS}
        onValueChange={(next) => handleSortChange(next === "created" ? "created" : "updated")}
        ariaLabel="排序方式"
        leadingIcon={<ArrowUpDown size={12} strokeWidth={2} />}
        searchable={false}
        align="end"
        testId="workbench-sort"
        popoverTestId="workbench-sort-popover"
        triggerClassName="min-w-[116px]"
        contentClassName="w-[152px]"
      />

      <div className="relative">
        <Search
          size={13}
          strokeWidth={2}
          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none"
        />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault();
              setQuery("");
            }
          }}
          placeholder="按名称搜索项目"
          aria-label="按名称搜索项目"
          className="h-8 w-56 sm:w-64 pl-7 pr-7 text-[13px] bg-white border border-ink-200 rounded-[var(--radius-md)] text-ink-900 placeholder:text-ink-400 transition-colors hover:border-ink-300 focus-visible:outline-none focus-visible:border-ink-500 focus-visible:ring-2 focus-visible:ring-ink-900/10"
          data-testid="workbench-search"
        />
        {query ? (
          <button
            type="button"
            aria-label="清空项目搜索"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded-[var(--radius-sm)] text-ink-400 hover:text-ink-800 hover:bg-ink-100 transition-colors cursor-pointer"
          >
            <X size={12} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
