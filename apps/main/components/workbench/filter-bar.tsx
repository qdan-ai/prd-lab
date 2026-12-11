"use client";

import { useMemo, useState } from "react";
import { Check, ChevronDown, RotateCcw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ComputedOwnerOption, VisibleDepartment, WorkbenchScopeMode } from "./types";

interface Props {
  scopeMode: WorkbenchScopeMode;
  visibleDepartments: VisibleDepartment[];
  unassignedTeamProjectCount: number;
  totalTeamCount: number;
  filteredCount: number;
  dept: string;
  owner: string;
  computedOwnerOptions: ComputedOwnerOption[];
  hasActiveFilters: boolean;
  onDeptChange: (nextDept: string) => void;
  onOwnerChange: (nextOwner: string) => void;
  onResetFilters: () => void;
}

export function WorkbenchFilterBar({
  scopeMode,
  visibleDepartments,
  unassignedTeamProjectCount,
  totalTeamCount,
  filteredCount,
  dept,
  owner,
  computedOwnerOptions,
  hasActiveFilters,
  onDeptChange,
  onOwnerChange,
  onResetFilters,
}: Props) {
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [ownerSearch, setOwnerSearch] = useState("");

  const selectedOwner = useMemo(
    () => computedOwnerOptions.find((o) => o.id === owner) ?? null,
    [computedOwnerOptions, owner],
  );

  const filteredOwners = useMemo(() => {
    const q = ownerSearch.trim().toLowerCase();
    if (!q) return computedOwnerOptions;
    return computedOwnerOptions.filter(
      (o) => o.name.toLowerCase().includes(q) || o.metaText.toLowerCase().includes(q),
    );
  }, [computedOwnerOptions, ownerSearch]);

  if (scopeMode === "none") return null;

  const singleDeptName = visibleDepartments[0]?.name ?? "";
  const scopeHintText =
    scopeMode === "all"
      ? "展示全站团队可见项目"
      : scopeMode === "multi"
        ? `展示已授权的 ${visibleDepartments.length} 个部门团队项目`
        : "展示本部门团队可见项目";

  const allOwnerScopeLabel =
    scopeMode === "single"
      ? "本部门范围"
      : dept
        ? "所选部门"
        : scopeMode === "all"
          ? "全站"
          : "已授权范围";

  return (
    <div
      className="px-3.5 py-2.5 bg-ink-50 border border-ink-200 rounded-[var(--radius-md)] flex items-center justify-between gap-3 flex-wrap"
      data-testid="workbench-filter-bar"
    >
      <div className="flex items-center gap-2.5 flex-wrap">
        {scopeMode === "single" ? (
          <span
            className="inline-flex items-center h-8 px-2.5 rounded-[var(--radius-md)] bg-white border border-ink-200 text-[12.5px] font-medium text-ink-800 max-w-[260px] truncate"
            title={`当前部门：${singleDeptName}`}
            data-testid="workbench-single-dept-label"
          >
            当前部门：{singleDeptName}
          </span>
        ) : (
          <select
            value={dept}
            onChange={(e) => onDeptChange(e.target.value)}
            aria-label="按部门筛选"
            data-testid="workbench-dept-select"
            className="h-8 min-w-[176px] max-w-[260px] px-2.5 text-[12.5px] bg-white border border-ink-200 rounded-[var(--radius-md)] text-ink-800 transition-colors hover:border-ink-300 focus-visible:outline-none focus-visible:border-ink-500 focus-visible:ring-2 focus-visible:ring-ink-900/10 cursor-pointer"
          >
            <option value="">
              {scopeMode === "all"
                ? `全部部门（${totalTeamCount}）`
                : `全部可见部门（${totalTeamCount}）`}
            </option>
            {visibleDepartments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}（{d.projectCount}）
              </option>
            ))}
            {scopeMode === "all" ? (
              <option value="unassigned">未归属（{unassignedTeamProjectCount}）</option>
            ) : null}
          </select>
        )}

        <Popover
          open={ownerOpen}
          onOpenChange={(next) => {
            setOwnerOpen(next);
            if (!next) setOwnerSearch("");
          }}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="按人员筛选"
              data-testid="workbench-owner-trigger"
              className="h-8 w-[216px] px-2.5 pr-7 relative text-left text-[12.5px] bg-white border border-ink-200 rounded-[var(--radius-md)] text-ink-800 transition-colors hover:border-ink-300 focus-visible:outline-none focus-visible:border-ink-500 focus-visible:ring-2 focus-visible:ring-ink-900/10 truncate cursor-pointer"
            >
              <span className="truncate block">
                {selectedOwner ? `人员：${selectedOwner.name}` : "人员：全部人员"}
              </span>
              <ChevronDown
                size={13}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none"
              />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[276px] p-1.5" data-testid="workbench-owner-popover">
            <div className="relative">
              <Search
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none"
              />
              <input
                type="text"
                autoFocus
                value={ownerSearch}
                onChange={(e) => setOwnerSearch(e.target.value)}
                placeholder="搜索人员姓名…"
                aria-label="搜索人员姓名"
                data-testid="workbench-owner-search"
                className="h-7 w-full pl-7 pr-2 text-[12px] bg-white border border-ink-200 rounded-[var(--radius-sm)] text-ink-900 placeholder:text-ink-400 focus-visible:outline-none focus-visible:border-ink-500"
              />
            </div>

            <ul
              className="max-h-56 overflow-y-auto mt-1.5 space-y-0.5"
              role="listbox"
              aria-label="人员筛选选项"
            >
              <li>
                <button
                  type="button"
                  role="option"
                  aria-selected={owner === ""}
                  data-testid="workbench-owner-option-all"
                  onClick={() => {
                    onOwnerChange("");
                    setOwnerOpen(false);
                    setOwnerSearch("");
                  }}
                  className={`w-full px-2 py-1.5 rounded-[var(--radius-sm)] text-[12.5px] flex items-center justify-between gap-2 text-left transition-colors ${
                    owner === ""
                      ? "bg-[color:var(--color-accent-bg)] text-ink-950 font-medium"
                      : "text-ink-800 hover:bg-ink-100"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 truncate">
                    {owner === "" ? <Check size={12} className="text-[color:var(--color-accent)] shrink-0" /> : null}
                    <span>全部人员</span>
                  </span>
                  <span className="text-[11px] text-ink-400 shrink-0">{allOwnerScopeLabel}</span>
                </button>
              </li>

              {filteredOwners.map((o) => {
                const selected = owner === o.id;
                return (
                  <li key={o.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-testid={`workbench-owner-option-${o.id}`}
                      onClick={() => {
                        onOwnerChange(o.id);
                        setOwnerOpen(false);
                        setOwnerSearch("");
                      }}
                      className={`w-full px-2 py-1.5 rounded-[var(--radius-sm)] text-[12.5px] flex items-center justify-between gap-2 text-left transition-colors ${
                        selected
                          ? "bg-[color:var(--color-accent-bg)] text-ink-950 font-medium"
                          : "text-ink-800 hover:bg-ink-100"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate min-w-0">
                        {selected ? (
                          <Check size={12} className="text-[color:var(--color-accent)] shrink-0" />
                        ) : null}
                        <span className="truncate">
                          {o.name}（{o.projectCount}）
                        </span>
                      </span>
                      {o.metaText ? (
                        <span
                          className={`text-[11px] shrink-0 max-w-[100px] truncate ${
                            o.isMoved
                              ? "px-1.5 rounded-[3px] bg-amber-50 text-amber-700"
                              : "text-ink-400"
                          }`}
                          title={o.metaText}
                        >
                          {o.metaText}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}

              {filteredOwners.length === 0 ? (
                <li className="py-2.5 text-center text-[12px] text-ink-400">无匹配人员</li>
              ) : null}
            </ul>
          </PopoverContent>
        </Popover>
      </div>

      <div className="flex items-center gap-2.5 text-[12px] text-ink-500">
        <span className="tabular-nums">
          {scopeHintText} · 显示 <strong className="font-semibold text-ink-900">{filteredCount}</strong> / 共{" "}
          {totalTeamCount} 个
        </span>
        {hasActiveFilters ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onResetFilters}
            data-testid="workbench-reset-filters"
            className="gap-1"
          >
            <RotateCcw size={11} />
            <span>重置筛选</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
