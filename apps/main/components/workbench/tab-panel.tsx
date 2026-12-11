"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, FolderOpen, Lock, MoreHorizontal, Plus, Trash2, Users } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { ProjectVisibilityDialog, type VisibilityTarget } from "@/components/project-visibility-dialog";
import { DeleteProjectModal } from "@/components/delete-project-modal";
import { useCreateDialogStore } from "@/components/create-dialog/use-create-dialog-store";
import { RepoChip } from "@/components/repo-project/repo-chip";
import { CollabChip } from "@/components/collab/collab-chip";
import { WorkbenchFilterBar } from "./filter-bar";
import { formatRelative } from "./format";
import { useWorkbenchSearchStore } from "./search-store";
import {
  buildWorkbenchSyncKey,
  buildWorkbenchUrl,
  computeOwnerFilterItems,
  filterWorkbenchProjects,
  getScopeMode,
  normalizeUrlFilterState,
  type OwnerOption,
  type VisibleDepartment,
  type WorkbenchProject,
  type WorkbenchScopeMode,
  type WorkbenchSort,
  type WorkbenchTab,
} from "./types";

export type {
  OwnerOption,
  VisibleDepartment,
  WorkbenchProject,
  WorkbenchScopeMode,
  WorkbenchSort,
  WorkbenchTab,
} from "./types";

interface Props {
  tab: WorkbenchTab;
  projects: WorkbenchProject[];
  initialSort?: WorkbenchSort;
  initialDept?: string;
  initialOwner?: string;
  canViewAllTeams?: boolean;
  visibleDepartments?: VisibleDepartment[];
  unassignedTeamProjectCount?: number;
  ownerOptions?: OwnerOption[];
  currentUserDepartmentId?: string | null;
}

export function WorkbenchTabPanel({
  tab,
  projects,
  initialSort = "updated",
  initialDept = "",
  initialOwner = "",
  canViewAllTeams = false,
  visibleDepartments = [],
  unassignedTeamProjectCount = 0,
  ownerOptions = [],
  currentUserDepartmentId = null,
}: Props) {
  const [visibilityTarget, setVisibilityTarget] = useState<VisibilityTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string; isRepo: boolean } | null>(
    null,
  );

  const syncKey = buildWorkbenchSyncKey({
    tab,
    sort: initialSort,
    dept: initialDept,
    owner: initialOwner,
  });

  const query = useWorkbenchSearchStore((s) => s.query);
  const setQuery = useWorkbenchSearchStore((s) => s.setQuery);
  const storeSyncKey = useWorkbenchSearchStore((s) => s.syncKey);
  const storeSort = useWorkbenchSearchStore((s) => s.sort);
  const storeDept = useWorkbenchSearchStore((s) => s.dept);
  const storeOwner = useWorkbenchSearchStore((s) => s.owner);
  const hydrate = useWorkbenchSearchStore((s) => s.hydrate);
  const updateFilters = useWorkbenchSearchStore((s) => s.updateFilters);

  const isSynced = storeSyncKey === syncKey;
  const sort = isSynced ? storeSort : initialSort;
  const dept = isSynced ? storeDept : initialDept;
  const owner = isSynced ? storeOwner : initialOwner;

  const prevTabRef = useRef<WorkbenchTab>(tab);
  useEffect(() => {
    if (prevTabRef.current !== tab) {
      prevTabRef.current = tab;
      setQuery("");
    }
    // Prefer live window.location.search so browser Back hitting Next.js Router Cache
    // never overwrites replaceState URL filters with stale SSR props.
    const nextState =
      typeof window !== "undefined"
        ? normalizeUrlFilterState({
            search: window.location.search,
            tab,
            canViewAllTeams,
            visibleDepartments,
            ownerOptions,
            teamProjects: tab === "team" ? projects : [],
          })
        : { sort: initialSort, dept: initialDept, owner: initialOwner };
    hydrate(syncKey, { tab, ...nextState });
  }, [tab, syncKey, initialSort, initialDept, initialOwner, canViewAllTeams, visibleDepartments, ownerOptions, projects, hydrate, setQuery]);

  // Keep filter/sort state synchronized with browser back/forward navigation.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      const normalized = normalizeUrlFilterState({
        search: window.location.search,
        tab,
        canViewAllTeams,
        visibleDepartments,
        ownerOptions,
        teamProjects: tab === "team" ? projects : [],
      });
      hydrate(syncKey, { tab, ...normalized });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [tab, syncKey, canViewAllTeams, visibleDepartments, ownerOptions, projects, hydrate]);

  const scopeMode: WorkbenchScopeMode = useMemo(
    () => getScopeMode(canViewAllTeams, visibleDepartments.length),
    [canViewAllTeams, visibleDepartments.length],
  );

  const effectiveDept =
    tab === "team" && scopeMode === "single" ? (visibleDepartments[0]?.id ?? "") : dept;

  const computedOwnerOptions = useMemo(() => {
    if (tab !== "team" || scopeMode === "none") return [];
    return computeOwnerFilterItems({
      ownerOptions,
      teamProjects: projects,
      effectiveDept,
      scopeMode,
    });
  }, [tab, scopeMode, ownerOptions, projects, effectiveDept]);

  const activeOwner = useMemo(() => {
    if (tab !== "team" || !owner) return "";
    return computedOwnerOptions.some((o) => o.id === owner) ? owner : "";
  }, [tab, owner, computedOwnerOptions]);

  const filtered = useMemo(
    () =>
      filterWorkbenchProjects({
        projects,
        tab,
        scopeMode,
        dept,
        owner: activeOwner,
        query,
        sort,
      }),
    [projects, tab, scopeMode, dept, activeOwner, query, sort],
  );

  const replaceUrl = (next: { dept: string; owner: string; sort: WorkbenchSort }) => {
    if (typeof window === "undefined") return;
    const nextUrl = buildWorkbenchUrl({
      tab,
      dept: tab === "team" ? next.dept : "",
      owner: tab === "team" ? next.owner : "",
      sort: next.sort,
    });
    window.history.replaceState(null, "", nextUrl);
  };

  const handleDeptChange = (nextDept: string) => {
    const nextEffectiveDept =
      scopeMode === "single" ? (visibleDepartments[0]?.id ?? "") : nextDept;
    const nextOwners = computeOwnerFilterItems({
      ownerOptions,
      teamProjects: projects,
      effectiveDept: nextEffectiveDept,
      scopeMode,
    });
    const nextOwner = activeOwner && nextOwners.some((o) => o.id === activeOwner) ? activeOwner : "";
    const merged = updateFilters(
      syncKey,
      { dept: nextDept, owner: nextOwner },
      { sort: initialSort, dept: initialDept, owner: initialOwner },
    );
    replaceUrl(merged);
  };

  const handleOwnerChange = (nextOwner: string) => {
    const merged = updateFilters(
      syncKey,
      { owner: nextOwner },
      { sort: initialSort, dept: initialDept, owner: initialOwner },
    );
    replaceUrl(merged);
  };

  const handleResetFilters = () => {
    const merged = updateFilters(
      syncKey,
      { dept: "", owner: "", query: "" },
      { sort: initialSort, dept: initialDept, owner: initialOwner },
    );
    replaceUrl(merged);
  };

  const hasTeamFilter = Boolean(dept || activeOwner || query.trim());

  return (
    <div className="space-y-4">
      {tab === "team" && scopeMode !== "none" ? (
        <WorkbenchFilterBar
          scopeMode={scopeMode}
          visibleDepartments={visibleDepartments}
          unassignedTeamProjectCount={unassignedTeamProjectCount}
          totalTeamCount={projects.length}
          filteredCount={filtered.length}
          dept={dept}
          owner={activeOwner}
          computedOwnerOptions={computedOwnerOptions}
          hasActiveFilters={hasTeamFilter}
          onDeptChange={handleDeptChange}
          onOwnerChange={handleOwnerChange}
          onResetFilters={handleResetFilters}
        />
      ) : null}

      {tab === "team" && scopeMode === "none" ? (
        <UnassignedEmptyState />
      ) : filtered.length === 0 ? (
        <EmptyState
          tab={tab}
          query={query.trim()}
          hasTeamFilter={hasTeamFilter}
          onResetFilters={handleResetFilters}
          onClearSearch={() => setQuery("")}
        />
      ) : (
        <ul
          className="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5"
          data-testid="workbench-grid"
        >
          {filtered.map((p) => (
            <ProjectCard
              key={p.id}
              project={p}
              tab={tab}
              scopeMode={scopeMode}
              currentUserDepartmentId={currentUserDepartmentId}
              onVisibility={() => setVisibilityTarget(p)}
              onDelete={() => setDeleteTarget({ id: p.id, name: p.name, isRepo: p.kind === "repo" })}
            />
          ))}
        </ul>
      )}

      <ProjectVisibilityDialog target={visibilityTarget} onClose={() => setVisibilityTarget(null)} />
      <DeleteProjectModal
        open={deleteTarget !== null}
        target={deleteTarget}
        isRepo={deleteTarget?.isRepo}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

function ProjectCard({
  project,
  tab,
  scopeMode,
  currentUserDepartmentId,
  onDelete,
  onVisibility,
}: {
  project: WorkbenchProject;
  tab: WorkbenchTab;
  scopeMode: WorkbenchScopeMode;
  currentUserDepartmentId: string | null;
  onDelete: () => void;
  onVisibility: () => void;
}) {
  return (
    <li className="h-full">
      <Link
        href={`/projects/${project.id}`}
        className="group relative flex flex-col justify-between h-full rounded-[var(--radius-md)] bg-white border border-ink-200 p-4 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 focus-visible:ring-offset-2 hover:bg-ink-50/60 hover:border-ink-300 hover:shadow-[var(--shadow-sm)]"
      >
        <div>
          <div className="flex items-start justify-between gap-2 mb-3">
            <div
              className="text-[14px] font-semibold text-ink-900 truncate leading-tight pr-1"
              title={project.name}
            >
              {project.name}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {project.kind === "repo" ? <RepoChip /> : null}
              {project.kind === "collab" ? <CollabChip /> : null}
              <VisibilityChip visibility={project.visibility} />
              {project.canManage || project.canChangeVisibility ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      aria-label={`${project.name} 菜单`}
                      data-testid={`card-menu-${project.id}`}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity p-0.5 hover:bg-ink-200 rounded-[var(--radius-sm)]"
                    >
                      <MoreHorizontal size={14} strokeWidth={2.25} className="text-ink-700" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                  >
                    {project.canChangeVisibility ? (
                      <DropdownMenuItem onSelect={onVisibility}>
                        {project.visibility === "team" ? "改为私有" : "改为团队可见"}
                      </DropdownMenuItem>
                    ) : null}
                    {project.canManage ? (
                      <DropdownMenuItem
                        destructive
                        onSelect={onDelete}
                        data-testid={`card-delete-${project.id}`}
                        className="gap-2"
                      >
                        <Trash2 size={13} />
                        删除项目
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          </div>

          <div className="text-[12px]">
            <CardActivityRow project={project} />
            <CardOwnerRow
              project={project}
              tab={tab}
              scopeMode={scopeMode}
              currentUserDepartmentId={currentUserDepartmentId}
            />
          </div>
        </div>

        <div className="mt-3 pt-2.5 pr-5 border-t border-ink-150 text-[11px] text-ink-400 select-none tabular-nums truncate">
          创建于 {formatRelative(project.createdAt)}
        </div>

        <ArrowRight
          size={13}
          className="absolute bottom-3.5 right-3.5 text-ink-300 group-hover:text-ink-700 group-hover:translate-x-0.5 transition-all"
        />
      </Link>
    </li>
  );
}

function CardActivityRow({ project }: { project: WorkbenchProject }) {
  if (project.kind === "collab") {
    return (
      <div className="tabular-nums truncate" data-testid="collab-card-meta">
        {project.snapshotCount > 0 ? (
          <span className="text-ink-700">
            {project.snapshotCount} 个版本
            {project.latestSnapshotAt ? (
              <>
                <span className="text-ink-300 mx-1.5">·</span>
                <span className="text-ink-500">最近更新 {formatRelative(project.latestSnapshotAt)}</span>
              </>
            ) : null}
          </span>
        ) : (
          <span className="text-ink-400">还没有版本</span>
        )}
      </div>
    );
  }

  const isRepo = project.kind === "repo";
  if (isRepo && project.snapshotCount === 0 && project.latestSnapshotAt) {
    return (
      <div className="tabular-nums truncate" data-testid="repo-draft-meta">
        <span className="text-ink-700">
          草稿
          <span className="text-ink-300 mx-1.5">·</span>
          <span className="text-ink-500">推送于 {formatRelative(project.latestSnapshotAt)}</span>
        </span>
      </div>
    );
  }

  if (project.snapshotCount > 0) {
    return (
      <div className="tabular-nums truncate">
        <span className="text-ink-700">
          {project.snapshotCount} 个版本
          {project.latestSnapshotAt ? (
            <>
              <span className="text-ink-300 mx-1.5">·</span>
              <span className="text-ink-500">
                {isRepo ? "推送于" : "最近"} {formatRelative(project.latestSnapshotAt)}
              </span>
            </>
          ) : null}
        </span>
      </div>
    );
  }

  return (
    <div className="tabular-nums truncate">
      <span className="text-ink-400">
        {isRepo ? "还没有从 G-canvas 推送版本" : "还没有上传版本"}
      </span>
    </div>
  );
}

function CardOwnerRow({
  project,
  tab,
  scopeMode,
  currentUserDepartmentId,
}: {
  project: WorkbenchProject;
  tab: WorkbenchTab;
  scopeMode: WorkbenchScopeMode;
  currentUserDepartmentId: string | null;
}) {
  const ownerDisplay = project.ownerArchived
    ? `${project.ownerName}（已归档）`
    : project.ownerName;
  const projDeptLabel = project.departmentName ?? "未归属";
  const isUnassignedDept = project.departmentId === null;

  if (tab === "team") {
    if (scopeMode === "single") {
      const fullText = `创建者：${ownerDisplay}`;
      return (
        <div
          className="mt-2 text-[11.5px] text-ink-500 truncate"
          title={fullText}
          data-testid="card-owner-row"
        >
          {fullText}
        </div>
      );
    }

    const fullText = `${ownerDisplay} · ${projDeptLabel}`;
    return (
      <div
        className="mt-2 flex items-center gap-1.5 text-[11.5px] text-ink-500 min-w-0"
        title={fullText}
        data-testid="card-owner-row"
      >
        <span className="truncate">{ownerDisplay}</span>
        <span className="text-ink-300 shrink-0">·</span>
        <span className="inline-flex items-center gap-1 text-[10.5px] px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-ink-100 text-ink-600 truncate max-w-[124px] shrink-0">
          {isUnassignedDept ? (
            <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0" />
          ) : null}
          <span className="truncate">{projDeptLabel}</span>
        </span>
      </div>
    );
  }

  // tab === "mine"
  if (!project.ownedByMe) {
    const fullText = `创建者：${ownerDisplay} · ${projDeptLabel}`;
    return (
      <div
        className="mt-2 flex items-center gap-1.5 text-[11.5px] text-ink-500 min-w-0"
        title={fullText}
        data-testid="card-owner-row"
      >
        <span className="truncate">创建者：{ownerDisplay}</span>
        <span className="text-ink-300 shrink-0">·</span>
        <span className="inline-flex items-center gap-1 text-[10.5px] px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-ink-100 text-ink-600 truncate max-w-[116px] shrink-0">
          {isUnassignedDept ? (
            <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0" />
          ) : null}
          <span className="truncate">{projDeptLabel}</span>
        </span>
      </div>
    );
  }

  if (project.departmentId !== currentUserDepartmentId) {
    const fullText = `项目归属：${projDeptLabel}`;
    return (
      <div
        className="mt-2 text-[11.5px] text-ink-500 truncate"
        title={fullText}
        data-testid="card-owner-row"
      >
        <span className="inline-flex items-center gap-1 text-[10.5px] px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-ink-100 text-ink-600 max-w-full truncate">
          {isUnassignedDept ? (
            <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0" />
          ) : null}
          <span className="truncate">{fullText}</span>
        </span>
      </div>
    );
  }

  return null;
}

export function VisibilityChip({ visibility }: { visibility: "private" | "team" }) {
  const isPrivate = visibility === "private";
  return (
    <span
      className={`shrink-0 inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-[0.04em] px-1.5 py-0.5 rounded-[var(--radius-sm)] border ${
        isPrivate
          ? "text-ink-500 bg-white border-ink-200"
          : "text-ink-700 bg-ink-100 border-ink-200"
      }`}
      title={
        isPrivate
          ? "私有项目（仅创建者及有效协作成员可见）"
          : "团队项目（同部门及授权可见者可见）"
      }
    >
      {isPrivate ? (
        <Lock size={9} strokeWidth={2.25} />
      ) : (
        <Users size={9} strokeWidth={2.25} />
      )}
      {isPrivate ? "私有" : "团队"}
    </span>
  );
}

function UnassignedEmptyState() {
  return (
    <div
      className="border border-dashed border-ink-200 rounded-[var(--radius-lg)] p-16 text-center bg-ink-50"
      data-testid="workbench-unassigned-empty"
    >
      <div className="inline-flex items-center justify-center w-14 h-14 rounded-[var(--radius-md)] bg-white border border-ink-200 shadow-[var(--shadow-sm)] mb-5">
        <Users size={20} strokeWidth={1.75} className="text-ink-500" />
      </div>
      <h2 className="text-[17px] font-semibold text-ink-900 mb-1.5 tracking-tight">
        尚未分配所属部门
      </h2>
      <p className="text-[13px] text-ink-500 max-w-md mx-auto leading-relaxed">
        你当前暂未归属任何部门，请联系管理员在『用户管理』中为你分配部门
      </p>
    </div>
  );
}

function EmptyState({
  tab,
  query,
  hasTeamFilter,
  onResetFilters,
  onClearSearch,
}: {
  tab: WorkbenchTab;
  query: string;
  hasTeamFilter: boolean;
  onResetFilters: () => void;
  onClearSearch: () => void;
}) {
  const openProject = useCreateDialogStore((s) => s.openProject);

  if (tab === "team" && hasTeamFilter) {
    return (
      <div
        className="border border-dashed border-ink-200 rounded-[var(--radius-lg)] p-14 text-center bg-ink-50"
        data-testid="workbench-filtered-empty"
      >
        <h2 className="text-[16px] font-semibold text-ink-900 mb-1 tracking-tight">
          当前筛选条件下没有匹配的项目
        </h2>
        <p className="text-[13px] text-ink-500 mb-5 max-w-sm mx-auto leading-relaxed">
          尝试切换其他部门、人员或清空关键词。
        </p>
        <Button variant="secondary" size="md" onClick={onResetFilters}>
          重置筛选
        </Button>
      </div>
    );
  }

  if (query) {
    return (
      <div className="border border-dashed border-ink-200 rounded-[var(--radius-lg)] p-14 text-center bg-ink-50">
        <h2 className="text-[16px] font-semibold text-ink-900 mb-1 tracking-tight">
          没有匹配「{query}」的项目
        </h2>
        <p className="text-[13px] text-ink-500 mb-5 max-w-sm mx-auto leading-relaxed">
          请检查名称关键词，或清空搜索查看全部项目。
        </p>
        <Button variant="secondary" size="md" onClick={onClearSearch}>
          清空搜索
        </Button>
      </div>
    );
  }

  const isTeam = tab === "team";
  const title = isTeam ? "可见范围内还没有团队项目" : "这里还很空";
  const hint = isTeam
    ? "将项目可见性设为「团队」后，同部门同事及授权负责人即可在这里看到。"
    : "从右上角创建你的第一个项目";

  return (
    <div className="border border-dashed border-ink-200 rounded-[var(--radius-lg)] p-16 text-center bg-ink-50">
      <div className="inline-flex items-center justify-center w-14 h-14 rounded-[var(--radius-md)] bg-white border border-ink-200 shadow-[var(--shadow-sm)] mb-5">
        <FolderOpen size={20} strokeWidth={1.75} className="text-ink-500" />
      </div>
      <h2 className="text-[17px] font-semibold text-ink-900 mb-1 tracking-tight">{title}</h2>
      <p className="text-[13px] text-ink-500 mb-5 max-w-sm mx-auto leading-relaxed">{hint}</p>
      {!isTeam ? (
        <Button
          variant="primary"
          size="md"
          className="gap-1.5"
          onClick={() => openProject()}
          data-testid="empty-new-project"
        >
          <Plus size={14} strokeWidth={2.25} />
          <span>新建项目</span>
        </Button>
      ) : null}
    </div>
  );
}
