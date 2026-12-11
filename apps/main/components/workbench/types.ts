export type WorkbenchTab = "mine" | "team";
export type WorkbenchSort = "updated" | "created";
export type WorkbenchScopeMode = "all" | "multi" | "single" | "none";

export interface VisibleDepartment {
  id: string;
  name: string;
  /** Count of active team-visible projects in this department (never member count). */
  projectCount: number;
}

export interface OwnerOption {
  id: string;
  name: string;
  /** Visible department ID, or null when unassigned / transferred outside viewer scope. */
  departmentId: string | null;
  /** Visible department name, or null when unassigned / transferred outside viewer scope. */
  departmentName: string | null;
  archived: boolean;
  /** True when the historical author is currently in a department outside the viewer's scope. */
  transferredOutside?: boolean;
}

export interface ComputedOwnerOption extends OwnerOption {
  projectCount: number;
  isMoved: boolean;
  metaText: string;
}

export interface TeamScopeBadge {
  label: string;
  tone: "accent" | "neutral";
}

export interface WorkbenchProject {
  id: string;
  name: string;
  visibility: "private" | "team";
  createdAt: string;
  effectiveUpdatedAt: string;
  ownedByMe: boolean;
  /** 仅创建者可删除。 */
  canManage: boolean;
  canChangeVisibility: boolean;
  /** repo = G-canvas 仓库项目；collab = 协同项目；upload = 普通上传项目 */
  kind: "upload" | "repo" | "collab";
  snapshotCount: number;
  latestSnapshotAt: string | null;
  ownerId: string;
  ownerName: string;
  ownerArchived: boolean;
  departmentId: string | null;
  departmentName: string | null;
}

const zhCollator = new Intl.Collator("zh-Hans-CN");

export function zhCompare(a: string, b: string): number {
  return zhCollator.compare(a, b);
}

export function getScopeMode(
  canViewAllTeams: boolean,
  visibleDepartmentCount: number,
): WorkbenchScopeMode {
  if (canViewAllTeams) return "all";
  if (visibleDepartmentCount >= 2) return "multi";
  if (visibleDepartmentCount === 1) return "single";
  return "none";
}

function compareDescId(a: string, b: string): number {
  if (a === b) return 0;
  return b > a ? 1 : -1;
}

export function sortWorkbenchProjects<
  T extends { effectiveUpdatedAt: string; createdAt: string; id: string },
>(list: readonly T[], sort: WorkbenchSort): T[] {
  return [...list].sort((a, b) => {
    if (sort === "updated") {
      const updatedDiff = Date.parse(b.effectiveUpdatedAt) - Date.parse(a.effectiveUpdatedAt);
      if (updatedDiff !== 0) return updatedDiff;
    }
    const createdDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return compareDescId(a.id, b.id);
  });
}

export function computeOwnerFilterItems(params: {
  ownerOptions: readonly OwnerOption[];
  teamProjects: readonly Pick<WorkbenchProject, "ownerId" | "departmentId">[];
  effectiveDept: string;
  scopeMode: WorkbenchScopeMode;
}): ComputedOwnerOption[] {
  const { ownerOptions, teamProjects, effectiveDept, scopeMode } = params;
  if (scopeMode === "none") return [];

  const scopeProjects =
    effectiveDept === "unassigned"
      ? teamProjects.filter((p) => p.departmentId === null)
      : effectiveDept
        ? teamProjects.filter((p) => p.departmentId === effectiveDept)
        : teamProjects;

  const projectCountByOwner = new Map<string, number>();
  for (const p of scopeProjects) {
    projectCountByOwner.set(p.ownerId, (projectCountByOwner.get(p.ownerId) ?? 0) + 1);
  }

  const matched = ownerOptions.filter((o) => {
    if (effectiveDept === "unassigned") {
      return (!o.archived && o.departmentId === null && !o.transferredOutside) || projectCountByOwner.has(o.id);
    }
    if (effectiveDept) {
      return (!o.archived && o.departmentId === effectiveDept) || projectCountByOwner.has(o.id);
    }
    return true;
  });

  return [...matched]
    .sort((a, b) => zhCompare(a.name, b.name))
    .map((o) => {
      const projectCount = projectCountByOwner.get(o.id) ?? 0;
      if (o.archived) {
        return { ...o, projectCount, isMoved: false, metaText: "已归档" };
      }
      if (effectiveDept === "unassigned") {
        if (o.departmentId !== null || o.transferredOutside) {
          return {
            ...o,
            projectCount,
            isMoved: true,
            metaText: o.departmentName ? `现属${o.departmentName}` : "已转岗",
          };
        }
        return { ...o, projectCount, isMoved: false, metaText: "未归属" };
      }
      if (effectiveDept) {
        const isMoved = o.departmentId !== effectiveDept;
        if (isMoved) {
          const metaText = o.transferredOutside
            ? "已转岗"
            : o.departmentName
              ? `现属${o.departmentName}`
              : "现属未归属";
          return { ...o, projectCount, isMoved: true, metaText };
        }
        return {
          ...o,
          projectCount,
          isMoved: false,
          metaText: scopeMode === "single" ? "" : (o.departmentName ?? "未归属"),
        };
      }
      // All visible departments / all site view
      if (o.transferredOutside) {
        return { ...o, projectCount, isMoved: true, metaText: "已转岗" };
      }
      return {
        ...o,
        projectCount,
        isMoved: false,
        metaText: scopeMode === "single" ? "" : (o.departmentName ?? "未归属"),
      };
    });
}

export function filterWorkbenchProjects(params: {
  projects: readonly WorkbenchProject[];
  tab: WorkbenchTab;
  scopeMode: WorkbenchScopeMode;
  dept: string;
  owner: string;
  query: string;
  sort: WorkbenchSort;
}): WorkbenchProject[] {
  const { projects, tab, scopeMode, dept, owner, query, sort } = params;
  let result: readonly WorkbenchProject[] = projects;

  if (tab === "team" && scopeMode !== "none") {
    if (dept === "unassigned") {
      result = result.filter((p) => p.departmentId === null);
    } else if (dept) {
      result = result.filter((p) => p.departmentId === dept);
    }
    if (owner) {
      result = result.filter((p) => p.ownerId === owner);
    }
  }

  const kw = query.trim().toLowerCase();
  if (kw) {
    result = result.filter((p) => p.name.toLowerCase().includes(kw));
  }

  return sortWorkbenchProjects(result, sort);
}

export function buildWorkbenchUrl(params: {
  tab: WorkbenchTab;
  dept: string;
  owner: string;
  sort: WorkbenchSort;
}): string {
  const qs = new URLSearchParams();
  qs.set("tab", params.tab);
  if (params.tab === "team") {
    if (params.dept) qs.set("dept", params.dept);
    if (params.owner) qs.set("owner", params.owner);
  }
  qs.set("sort", params.sort);
  return `/projects?${qs.toString()}`;
}

export function buildWorkbenchSyncKey(params: {
  tab: WorkbenchTab;
  sort: WorkbenchSort;
  dept: string;
  owner: string;
}): string {
  return `${params.tab}|${params.sort}|${params.dept}|${params.owner}`;
}

export function normalizeUrlFilterState(params: {
  search: string;
  tab: WorkbenchTab;
  canViewAllTeams: boolean;
  visibleDepartments: readonly VisibleDepartment[];
  ownerOptions: readonly OwnerOption[];
  teamProjects: readonly Pick<WorkbenchProject, "ownerId" | "departmentId">[];
}): { dept: string; owner: string; sort: WorkbenchSort } {
  const qs = new URLSearchParams(params.search);
  const sort: WorkbenchSort = qs.get("sort") === "created" ? "created" : "updated";
  if (params.tab !== "team") {
    return { dept: "", owner: "", sort };
  }

  const scopeMode = getScopeMode(params.canViewAllTeams, params.visibleDepartments.length);
  if (scopeMode === "none") {
    return { dept: "", owner: "", sort };
  }

  const rawDept = qs.get("dept") ?? "";
  let dept = "";
  if (scopeMode === "all" && rawDept === "unassigned") {
    dept = "unassigned";
  } else if (
    (scopeMode === "all" || scopeMode === "multi") &&
    rawDept &&
    params.visibleDepartments.some((d) => d.id === rawDept)
  ) {
    dept = rawDept;
  }

  const effectiveDept = scopeMode === "single" ? (params.visibleDepartments[0]?.id ?? "") : dept;
  const rawOwner = qs.get("owner") ?? "";
  const validOwners = computeOwnerFilterItems({
    ownerOptions: params.ownerOptions,
    teamProjects: params.teamProjects,
    effectiveDept,
    scopeMode,
  });
  const owner = rawOwner && validOwners.some((o) => o.id === rawOwner) ? rawOwner : "";

  return { dept, owner, sort };
}
