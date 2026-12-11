"use client";

import { Search } from "lucide-react";
import { useWorkbenchSearchStore } from "./search-store";
import { buildWorkbenchUrl, type WorkbenchSort, type WorkbenchTab } from "./types";

interface Props {
  tab?: WorkbenchTab;
  initialSort?: WorkbenchSort;
  initialDept?: string;
  initialOwner?: string;
  syncKey?: string;
}

export function WorkbenchSearchBox({
  tab = "mine",
  initialSort = "updated",
  initialDept = "",
  initialOwner = "",
  syncKey = "",
}: Props) {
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
      <select
        value={activeSort}
        onChange={(e) => handleSortChange(e.target.value === "created" ? "created" : "updated")}
        aria-label="排序方式"
        data-testid="workbench-sort"
        className="h-8 px-2.5 text-[12.5px] bg-white border border-ink-200 rounded-[var(--radius-md)] text-ink-800 transition-colors hover:border-ink-300 focus-visible:outline-none focus-visible:border-ink-500 focus-visible:ring-2 focus-visible:ring-ink-900/10 cursor-pointer"
      >
        <option value="updated">排序：最近更新</option>
        <option value="created">排序：最新创建</option>
      </select>

      <div className="relative">
        <Search
          size={13}
          strokeWidth={2}
          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none"
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="按名称搜索项目"
          aria-label="按名称搜索项目"
          className="h-8 w-56 sm:w-64 pl-7 pr-2.5 text-[13px] bg-white border border-ink-200 rounded-[var(--radius-md)] text-ink-900 placeholder:text-ink-400 transition-colors focus-visible:outline-none focus-visible:border-ink-500 focus-visible:ring-2 focus-visible:ring-ink-900/10"
          data-testid="workbench-search"
        />
      </div>
    </div>
  );
}
