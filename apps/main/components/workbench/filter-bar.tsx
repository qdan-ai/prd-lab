"use client";

import { useMemo } from "react";
import { Building2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectPopover, type SelectPopoverOption } from "@/components/ui/select-popover";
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
  const allOwnerScopeLabel =
    scopeMode === "single"
      ? "本部门"
      : dept
        ? "所选部门"
        : scopeMode === "all"
          ? "全站"
          : "已授权";

  const deptOptions = useMemo<SelectPopoverOption[]>(() => {
    if (scopeMode === "single" || scopeMode === "none") return [];
    const list: SelectPopoverOption[] = [
      {
        value: "",
        label: scopeMode === "all" ? "全部部门" : "全部可见部门",
        meta: `${totalTeamCount}`,
        testId: "workbench-dept-option-all",
      },
      ...visibleDepartments.map((d, index) => ({
        value: d.id,
        label: d.name,
        meta: `${d.projectCount}`,
        separatorBefore: index === 0,
        testId: `workbench-dept-option-${d.id}`,
      })),
    ];
    if (scopeMode === "all") {
      list.push({
        value: "unassigned",
        label: "未归属",
        meta: `${unassignedTeamProjectCount}`,
        dotTone: "warning",
        separatorBefore: true,
        testId: "workbench-dept-option-unassigned",
      });
    }
    return list;
  }, [scopeMode, totalTeamCount, visibleDepartments, unassignedTeamProjectCount]);

  const ownerOptions = useMemo<SelectPopoverOption[]>(() => {
    return [
      {
        value: "",
        label: "全部人员",
        meta: allOwnerScopeLabel,
        testId: "workbench-owner-option-all",
      },
      ...computedOwnerOptions.map((o, index) => ({
        value: o.id,
        label: `${o.name}（${o.projectCount}）`,
        meta: o.metaText || undefined,
        metaTone: o.isMoved ? ("warning" as const) : ("muted" as const),
        keywords: `${o.name} ${o.metaText}`,
        separatorBefore: index === 0,
        testId: `workbench-owner-option-${o.id}`,
      })),
    ];
  }, [allOwnerScopeLabel, computedOwnerOptions]);

  const selectedOwnerName = useMemo(() => {
    if (!owner) return "全部人员";
    return computedOwnerOptions.find((o) => o.id === owner)?.name ?? "全部人员";
  }, [computedOwnerOptions, owner]);

  if (scopeMode === "none") return null;

  const singleDeptName = visibleDepartments[0]?.name ?? "";

  return (
    <div
      className="flex items-center justify-between gap-3 flex-wrap py-0.5"
      data-testid="workbench-filter-bar"
    >
      <div className="flex items-center gap-2.5 flex-wrap">
        {scopeMode === "single" ? (
          <span
            className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-500 max-w-[280px] truncate select-none"
            title={`本部门：${singleDeptName}`}
            data-testid="workbench-single-dept-label"
          >
            <Building2 size={13} strokeWidth={1.9} className="text-ink-400 shrink-0" aria-hidden />
            <span className="truncate">
              本部门 · <strong className="font-medium text-ink-800">{singleDeptName}</strong>
            </span>
          </span>
        ) : (
          <SelectPopover
            value={dept}
            options={deptOptions}
            onValueChange={(next) => onDeptChange(next)}
            ariaLabel="按部门筛选"
            prefixLabel="部门："
            searchable="auto"
            searchPlaceholder="搜索部门名称…"
            emptyText="无匹配部门"
            active={Boolean(dept)}
            testId="workbench-dept-select"
            popoverTestId="workbench-dept-popover"
            searchTestId="workbench-dept-search"
            triggerClassName="min-w-[168px] max-w-[240px]"
            contentClassName="w-[248px]"
          />
        )}

        <SelectPopover
          value={owner}
          options={ownerOptions}
          onValueChange={(next) => onOwnerChange(next)}
          ariaLabel="按人员筛选"
          prefixLabel="人员："
          triggerLabel={selectedOwnerName}
          searchable
          searchPlaceholder="搜索人员姓名…"
          emptyText="无匹配人员"
          active={Boolean(owner)}
          testId="workbench-owner-trigger"
          popoverTestId="workbench-owner-popover"
          searchTestId="workbench-owner-search"
          triggerClassName="w-[200px]"
          contentClassName="w-[276px]"
        />
      </div>

      <div className="flex items-center gap-2 text-[12px] text-ink-500">
        <span className="tabular-nums">
          {hasActiveFilters ? (
            <>
              已筛选 <strong className="font-semibold text-ink-900">{filteredCount}</strong> / {totalTeamCount} 个
            </>
          ) : (
            <>
              共 <strong className="font-medium text-ink-700">{totalTeamCount}</strong> 个项目
            </>
          )}
        </span>
        {hasActiveFilters ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onResetFilters}
            data-testid="workbench-reset-filters"
            className="h-7 px-2 gap-1 text-ink-600 hover:text-ink-900"
          >
            <RotateCcw size={11} />
            <span>重置</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
