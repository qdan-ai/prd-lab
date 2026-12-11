import {
  collabVersions,
  db,
  departments,
  isCollabEnabled,
  projectMembers,
  projectReadableBy,
  projects,
  snapshotInAudience,
  snapshots,
  users,
  userVisibleDepartments,
  versions,
} from "@prd-lab/core";
import { repoProjectSummaries } from "@prd-lab/core/repo";
import { and, count, eq, inArray, isNull, max, ne, or } from "drizzle-orm";
import { redirect } from "next/navigation";
import { auth, signOut } from "@/auth";
import { isCredentialVersion } from "@/lib/auth/session";
import { accountEntryUrl } from "@/lib/account-ui/safe-callback";
import { canChangeProjectVisibility, canEditProject } from "@/lib/api/owner-check";
import { AccountUnavailable } from "@/components/account/account-page";
import { CommandSwitcher } from "@/components/command-switcher";
import { CreateDialog } from "@/components/create-dialog";
import { GlobalHotkeys } from "@/components/global-hotkeys";
import { ProjectsHeader } from "@/components/layout/projects-header";
import { WorkbenchTitleBlock } from "@/components/workbench/title-block";
import { WorkbenchTabs } from "@/components/workbench/tabs";
import { WorkbenchTabPanel } from "@/components/workbench/tab-panel";
import { WorkbenchSearchBox } from "@/components/workbench/search-box";
import {
  buildWorkbenchSyncKey,
  computeOwnerFilterItems,
  getScopeMode,
  sortWorkbenchProjects,
  zhCompare,
  type OwnerOption,
  type TeamScopeBadge,
  type VisibleDepartment,
  type WorkbenchProject,
  type WorkbenchSort,
  type WorkbenchTab,
} from "@/components/workbench/types";

type ParamValue = string | string[] | undefined;
type SearchParams = Promise<{
  tab?: ParamValue;
  dept?: ParamValue;
  owner?: ParamValue;
  sort?: ParamValue;
}>;

function firstParam(v: ParamValue): string | undefined {
  const raw = Array.isArray(v) ? v[0] : v;
  return typeof raw === "string" ? raw : undefined;
}

function toUtcDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const normalized =
    value.includes("T") || value.endsWith("Z")
      ? value
      : `${value.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export default async function ProjectsListPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const session = await auth();
  if (session?.error === "authentication_unavailable") {
    return <AccountUnavailable path="/projects" />;
  }
  if (!session?.user?.id) {
    redirect(accountEntryUrl("/login", "/projects"));
  }

  // Fresh DB check aligned with apps/main/lib/auth/session.ts (defeats 60s JWT cache window).
  let dbUser: {
    id: string;
    name: string;
    role: "admin" | "editor";
    departmentId: string | null;
    teamViewScope: "own_dept" | "custom" | "all";
    archivedAt: Date | null;
    credentialVersion: number;
    passwordHash: string | null;
  } | undefined;
  try {
    const [row] = await db
      .select({
        id: users.id,
        name: users.name,
        role: users.role,
        departmentId: users.departmentId,
        teamViewScope: users.teamViewScope,
        archivedAt: users.archivedAt,
        credentialVersion: users.credentialVersion,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(eq(users.id, session.user.id))
      .limit(1);
    dbUser = row;
  } catch {
    return <AccountUnavailable path="/projects" />;
  }

  if (
    !dbUser ||
    dbUser.archivedAt !== null ||
    !isCredentialVersion(session.user.credentialVersion) ||
    dbUser.credentialVersion !== session.user.credentialVersion ||
    (dbUser.role === "admin" && dbUser.passwordHash === null)
  ) {
    redirect(`${accountEntryUrl("/login", "/projects")}&reauth=1`);
  }

  async function logout() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }

  const userId = dbUser.id;
  const userName = dbUser.name;
  const isAdmin = dbUser.role === "admin";
  const canViewAllTeams = isAdmin || dbUser.teamViewScope === "all";

  const params = await searchParams;
  const rawTab = firstParam(params.tab);
  const rawDept = firstParam(params.dept);
  const rawOwner = firstParam(params.owner);
  const rawSort = firstParam(params.sort);
  const isLegacyAllTab = rawTab === "all";
  const tab: WorkbenchTab = rawTab === "team" || isLegacyAllTab ? "team" : "mine";
  const sort: WorkbenchSort = rawSort === "created" ? "created" : "updated";

  // Resolve allowed departments for non-all users.
  const allowedDeptIds = new Set<string>();
  if (!canViewAllTeams) {
    if (dbUser.departmentId) allowedDeptIds.add(dbUser.departmentId);
    if (dbUser.teamViewScope === "custom") {
      const extraRows = await db
        .select({ departmentId: userVisibleDepartments.departmentId })
        .from(userVisibleDepartments)
        .where(eq(userVisibleDepartments.userId, userId));
      for (const row of extraRows) {
        allowedDeptIds.add(row.departmentId);
      }
    }
  }

  // Explicit active memberships so cross-department collab/repo projects stay in "mine".
  const membershipRows = await db
    .select({ projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(and(eq(projectMembers.userId, userId), isNull(projectMembers.removedAt)));
  const memberProjectIds = new Set(membershipRows.map((r) => r.projectId));

  // 1) All readable projects (Scheme A + collab feature flag).
  const collabEnabled = isCollabEnabled();
  const list = (
    await db
      .select({
        id: projects.id,
        name: projects.name,
        visibility: projects.visibility,
        ownerId: projects.ownerId,
        kind: projects.kind,
        departmentId: projects.departmentId,
        createdAt: projects.createdAt,
      })
      .from(projects)
      .where(projectReadableBy(userId))
  ).filter((p) => collabEnabled || p.kind !== "collab");

  // 2) Two-tab partitioning (strictly excludes cross-dept collab projects from "team").
  const mineList = list.filter(
    (p) =>
      p.ownerId === userId ||
      ((p.kind === "repo" || p.kind === "collab") && memberProjectIds.has(p.id)),
  );
  const teamList = list.filter((p) => {
    if (p.visibility !== "team") return false;
    if (canViewAllTeams) return true;
    return p.departmentId !== null && allowedDeptIds.has(p.departmentId);
  });

  // 3) RSC zero-leakage scoping for departments & owners.
  let visibleDepartments: VisibleDepartment[] = [];
  let unassignedTeamProjectCount = 0;
  let ownerOptions: OwnerOption[] = [];
  let initialDept = "";
  let initialOwner = "";
  let teamScopeBadge: TeamScopeBadge | null = null;

  const ownerMetaMap = new Map<string, { name: string; archived: boolean }>();
  const deptNameMap = new Map<string, string>();

  if (tab === "team") {
    const deptRows = canViewAllTeams
      ? await db.select({ id: departments.id, name: departments.name }).from(departments)
      : allowedDeptIds.size > 0
        ? await db
            .select({ id: departments.id, name: departments.name })
            .from(departments)
            .where(inArray(departments.id, [...allowedDeptIds]))
        : [];

    const teamCountByDept = new Map<string, number>();
    for (const p of teamList) {
      if (p.departmentId) {
        teamCountByDept.set(p.departmentId, (teamCountByDept.get(p.departmentId) ?? 0) + 1);
      } else if (canViewAllTeams) {
        unassignedTeamProjectCount += 1;
      }
    }

    visibleDepartments = deptRows
      .map((d) => ({
        id: d.id,
        name: d.name,
        projectCount: teamCountByDept.get(d.id) ?? 0,
      }))
      .sort((a, b) => zhCompare(a.name, b.name));

    for (const d of visibleDepartments) {
      deptNameMap.set(d.id, d.name);
    }

    const teamListOwnerIds = [...new Set(teamList.map((p) => p.ownerId))];
    let ownerRows: Array<{
      id: string;
      name: string;
      departmentId: string | null;
      archivedAt: Date | null;
    }> = [];

    if (canViewAllTeams) {
      const cond =
        teamListOwnerIds.length > 0
          ? or(isNull(users.archivedAt), inArray(users.id, teamListOwnerIds))
          : isNull(users.archivedAt);
      ownerRows = await db
        .select({
          id: users.id,
          name: users.name,
          departmentId: users.departmentId,
          archivedAt: users.archivedAt,
        })
        .from(users)
        .where(cond);
    } else if (allowedDeptIds.size > 0) {
      const activeInAllowed = and(
        isNull(users.archivedAt),
        inArray(users.departmentId, [...allowedDeptIds]),
      );
      const cond =
        teamListOwnerIds.length > 0
          ? or(activeInAllowed, inArray(users.id, teamListOwnerIds))
          : activeInAllowed;
      ownerRows = await db
        .select({
          id: users.id,
          name: users.name,
          departmentId: users.departmentId,
          archivedAt: users.archivedAt,
        })
        .from(users)
        .where(cond);
    }

    ownerOptions = ownerRows
      .map((u) => {
        const archived = u.archivedAt !== null;
        ownerMetaMap.set(u.id, { name: u.name, archived });
        if (u.departmentId === null) {
          return {
            id: u.id,
            name: u.name,
            departmentId: null,
            departmentName: null,
            archived,
          } satisfies OwnerOption;
        }
        const canSeeOwnerDept = canViewAllTeams || allowedDeptIds.has(u.departmentId);
        if (!canSeeOwnerDept) {
          // Never leak unauthorized department IDs or names to scoped viewers.
          return {
            id: u.id,
            name: u.name,
            departmentId: null,
            departmentName: null,
            archived,
            transferredOutside: true,
          } satisfies OwnerOption;
        }
        return {
          id: u.id,
          name: u.name,
          departmentId: u.departmentId,
          departmentName: deptNameMap.get(u.departmentId) ?? null,
          archived,
        } satisfies OwnerOption;
      })
      .sort((a, b) => zhCompare(a.name, b.name));

    const scopeMode = getScopeMode(canViewAllTeams, visibleDepartments.length);
    if (scopeMode === "all") {
      teamScopeBadge = { label: "全部部门", tone: "accent" };
    } else if (scopeMode === "multi") {
      teamScopeBadge = { label: `${visibleDepartments.length} 个部门`, tone: "accent" };
    } else if (scopeMode === "single" && visibleDepartments[0]) {
      teamScopeBadge = { label: visibleDepartments[0].name, tone: "neutral" };
    }

    // Validate URL filter params against viewer scope.
    if (scopeMode === "all" && rawDept === "unassigned") {
      initialDept = "unassigned";
    } else if (
      (scopeMode === "all" || scopeMode === "multi") &&
      rawDept &&
      visibleDepartments.some((d) => d.id === rawDept)
    ) {
      initialDept = rawDept;
    }

    if (scopeMode !== "none" && rawOwner) {
      const effectiveDept = scopeMode === "single" ? (visibleDepartments[0]?.id ?? "") : initialDept;
      const validOwners = computeOwnerFilterItems({
        ownerOptions,
        teamProjects: teamList,
        effectiveDept,
        scopeMode,
      });
      if (validOwners.some((o) => o.id === rawOwner)) {
        initialOwner = rawOwner;
      }
    }

    if (isLegacyAllTab) {
      const qs = new URLSearchParams();
      qs.set("tab", "team");
      if (initialDept) qs.set("dept", initialDept);
      if (initialOwner) qs.set("owner", initialOwner);
      if (rawSort === "created" || rawSort === "updated") qs.set("sort", rawSort);
      redirect(`/projects?${qs.toString()}`);
    }
  } else {
    // tab === "mine": never send visibleDepartments or ownerOptions.
    const mineOwnerIds = [...new Set(mineList.map((p) => p.ownerId))];
    const mineDeptIds = new Set<string>();
    for (const p of mineList) {
      if (p.departmentId) mineDeptIds.add(p.departmentId);
    }
    if (!canViewAllTeams && allowedDeptIds.size === 1) {
      for (const id of allowedDeptIds) mineDeptIds.add(id);
    }

    const [mineOwners, mineDepts] = await Promise.all([
      mineOwnerIds.length === 0
        ? []
        : db
            .select({ id: users.id, name: users.name, archivedAt: users.archivedAt })
            .from(users)
            .where(inArray(users.id, mineOwnerIds)),
      mineDeptIds.size === 0
        ? []
        : db
            .select({ id: departments.id, name: departments.name })
            .from(departments)
            .where(inArray(departments.id, [...mineDeptIds])),
    ]);

    for (const u of mineOwners) {
      ownerMetaMap.set(u.id, { name: u.name, archived: u.archivedAt !== null });
    }
    for (const d of mineDepts) {
      deptNameMap.set(d.id, d.name);
    }

    if (canViewAllTeams) {
      teamScopeBadge = { label: "全部部门", tone: "accent" };
    } else if (allowedDeptIds.size >= 2) {
      teamScopeBadge = { label: `${allowedDeptIds.size} 个部门`, tone: "accent" };
    } else if (allowedDeptIds.size === 1) {
      const singleId = [...allowedDeptIds][0]!;
      const singleName = deptNameMap.get(singleId);
      if (singleName) {
        teamScopeBadge = { label: singleName, tone: "neutral" };
      }
    }
  }

  // 4) Activity timestamps across upload / repo / collab projects.
  const uploadIds = list.filter((p) => p.kind === "upload").map((p) => p.id);
  const repoIds = list.filter((p) => p.kind === "repo").map((p) => p.id);
  const collabIds = list.filter((p) => p.kind === "collab").map((p) => p.id);

  const [snapshotStats, repoSummaries, collabStats] = await Promise.all([
    uploadIds.length === 0
      ? []
      : db
          .select({
            projectId: versions.projectId,
            snapshotCount: count(snapshots.id),
            latestAt: max(snapshots.createdAt),
          })
          .from(snapshots)
          .innerJoin(versions, eq(versions.id, snapshots.versionId))
          .where(
            and(
              inArray(versions.projectId, uploadIds),
              isNull(snapshots.archivedAt),
              isNull(versions.archivedAt),
              snapshotInAudience("guest"),
            ),
          )
          .groupBy(versions.projectId),
    repoProjectSummaries(repoIds),
    collabIds.length === 0
      ? []
      : db
          .select({
            projectId: collabVersions.projectId,
            versionCount: count(collabVersions.id),
            latestAt: max(collabVersions.updatedAt),
          })
          .from(collabVersions)
          .where(
            and(
              inArray(collabVersions.projectId, collabIds),
              ne(collabVersions.state, "abandoned"),
            ),
          )
          .groupBy(collabVersions.projectId),
  ]);

  const snapshotCountByProject = new Map<string, number>();
  const latestUploadByProject = new Map<string, Date>();
  for (const r of snapshotStats) {
    snapshotCountByProject.set(r.projectId, Number(r.snapshotCount));
    const latest = toUtcDate(r.latestAt);
    if (latest) latestUploadByProject.set(r.projectId, latest);
  }

  const collabStatsByProject = new Map<string, { versionCount: number; latestAt: Date | null }>();
  for (const r of collabStats) {
    collabStatsByProject.set(r.projectId, {
      versionCount: Number(r.versionCount),
      latestAt: toUtcDate(r.latestAt),
    });
  }

  const contentActivityAtOf = (p: (typeof list)[number]): Date | null => {
    if (p.kind === "repo") return toUtcDate(repoSummaries.get(p.id)?.lastPushedAt ?? null);
    if (p.kind === "collab") return collabStatsByProject.get(p.id)?.latestAt ?? null;
    return latestUploadByProject.get(p.id) ?? null;
  };

  // Global latest aggregates real contentActivityAt only (never empty project createdAt).
  let globalLatest: Date | null = null;
  for (const p of list) {
    const activityAt = contentActivityAtOf(p);
    if (activityAt && (!globalLatest || activityAt.getTime() > globalLatest.getTime())) {
      globalLatest = activityAt;
    }
  }

  const toCardData = (p: (typeof list)[number]): WorkbenchProject => {
    const contentAt = contentActivityAtOf(p);
    const effectiveAt =
      contentAt && contentAt.getTime() > p.createdAt.getTime() ? contentAt : p.createdAt;
    const ownerMeta = ownerMetaMap.get(p.ownerId);

    return {
      id: p.id,
      name: p.name,
      visibility: p.visibility,
      createdAt: p.createdAt.toISOString(),
      effectiveUpdatedAt: effectiveAt.toISOString(),
      ownedByMe: p.ownerId === userId,
      canManage: canEditProject(p, { userId }),
      canChangeVisibility: canChangeProjectVisibility(
        p,
        { userId, isAdmin },
        p.visibility === "team" ? "private" : "team",
      ),
      kind: p.kind,
      snapshotCount:
        p.kind === "repo"
          ? (repoSummaries.get(p.id)?.versionCount ?? 0)
          : p.kind === "collab"
            ? (collabStatsByProject.get(p.id)?.versionCount ?? 0)
            : (snapshotCountByProject.get(p.id) ?? 0),
      latestSnapshotAt: contentAt ? contentAt.toISOString() : null,
      ownerId: p.ownerId,
      ownerName: ownerMeta?.name ?? (p.ownerId === userId ? userName : "未知用户"),
      ownerArchived: ownerMeta?.archived ?? false,
      departmentId: p.departmentId,
      departmentName: p.departmentId ? (deptNameMap.get(p.departmentId) ?? null) : null,
    };
  };

  const activeProjects = sortWorkbenchProjects(
    (tab === "team" ? teamList : mineList).map(toCardData),
    sort,
  );
  const syncKey = buildWorkbenchSyncKey({
    tab,
    sort,
    dept: initialDept,
    owner: initialOwner,
  });

  return (
    <div className="min-h-screen bg-white">
      <ProjectsHeader userName={userName} logoutAction={logout} />

      <main className="max-w-[1600px] mx-auto px-8 py-10">
        <div className="space-y-8">
          <WorkbenchTitleBlock
            userName={userName}
            totalProjects={list.length}
            latestUploadAt={globalLatest}
          />

          <div className="space-y-4">
            <div className="flex items-end justify-between gap-4 flex-wrap border-b border-ink-200">
              <WorkbenchTabs
                active={tab}
                mineCount={mineList.length}
                teamCount={teamList.length}
                initialSort={sort}
                syncKey={syncKey}
                teamScopeBadge={teamScopeBadge}
              />
              <div className="pb-2.5">
                <WorkbenchSearchBox
                  tab={tab}
                  initialSort={sort}
                  initialDept={initialDept}
                  initialOwner={initialOwner}
                  syncKey={syncKey}
                />
              </div>
            </div>
            <WorkbenchTabPanel
              tab={tab}
              projects={activeProjects}
              initialSort={sort}
              initialDept={initialDept}
              initialOwner={initialOwner}
              canViewAllTeams={tab === "team" ? canViewAllTeams : false}
              visibleDepartments={visibleDepartments}
              unassignedTeamProjectCount={unassignedTeamProjectCount}
              ownerOptions={ownerOptions}
              currentUserDepartmentId={dbUser.departmentId}
            />
          </div>
        </div>
      </main>

      <CommandSwitcher />
      <CreateDialog collabEnabled={collabEnabled} userDepartmentId={dbUser.departmentId} />
      <GlobalHotkeys />
    </div>
  );
}
