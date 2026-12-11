import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  departments,
  isUuid,
  projects,
  userVisibleDepartments,
  users,
  type Department,
  type DepartmentRef,
  type TeamViewScope,
  type User,
} from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard";
import type {
  AdminAccountUser,
  DepartmentItem,
  SetUserDepartmentResult,
  SetUserTeamScopeResult,
} from "@/lib/api-client";
import { insertReturning } from "@/lib/db/insert-returning";
import { AccountError } from "./account-errors";
import {
  parseDepartmentName,
  parseUserDepartment,
  parseUserTeamScope,
} from "./account-input";
import {
  accountTransaction,
  assertAdminSessionPreflight,
  DepartmentMissingError,
  lockAccountUsers,
  requireLockedAccountSession,
  type AccountTransaction,
} from "./account-session";

const zhCollator = new Intl.Collator("zh-Hans-CN");

function sortDepartmentRefs(refs: DepartmentRef[]): DepartmentRef[] {
  return [...refs].sort((a, b) => zhCollator.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

function extractAffectedRows(result: unknown): number {
  const head = Array.isArray(result) ? result[0] : result;
  return (head as { affectedRows?: number } | undefined)?.affectedRows ?? 0;
}

/**
 * 全局单向锁序 DAG 第一环：`departments` 主键升序逐行 `FOR UPDATE`（恒走 `type=const`，零 Gap Lock）。
 * 严禁使用 `WHERE id IN (...) FOR UPDATE`（小表易退化全表 Next-Key Lock 致并发 INSERT 死锁）。
 * 任意单个 ID 命中 0 行立刻抛出 DepartmentMissingError 中止并回滚事务（释放 Gap Lock）。
 */
export async function lockDepartments(
  tx: AccountTransaction,
  ids: string[],
): Promise<Map<string, Department>> {
  const rows = new Map<string, Department>();
  for (const id of [...new Set(ids)].sort()) {
    const [row] = await tx
      .select()
      .from(departments)
      .where(eq(departments.id, id))
      .limit(1)
      .for("update");
    if (!row) throw new DepartmentMissingError(id);
    rows.set(id, row);
  }
  return rows;
}

/**
 * 事务内 `lockDepartments` 缺行回滚后，在事务外无锁核验当前 session 管理员身份：
 * 非活跃/凭证失效返 401，非 admin 返 403，确认仍为活跃 admin 才返 404 department_not_found。
 */
async function withDepartmentLockRecovery<T>(
  session: Session,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DepartmentMissingError) {
      await assertAdminSessionPreflight(session);
      throw new AccountError("department_not_found");
    }
    throw error;
  }
}

async function loadAdminAccountUser(
  tx: AccountTransaction,
  user: User,
  knownDepartment?: DepartmentRef | null,
): Promise<AdminAccountUser> {
  let department: DepartmentRef | null = null;
  if (user.departmentId) {
    if (knownDepartment && knownDepartment.id === user.departmentId) {
      department = { id: knownDepartment.id, name: knownDepartment.name };
    } else {
      const [dept] = await tx
        .select({ id: departments.id, name: departments.name })
        .from(departments)
        .where(eq(departments.id, user.departmentId))
        .limit(1);
      department = dept ?? null;
    }
  }

  let visibleDepartments: DepartmentRef[] = [];
  if (user.teamViewScope === "custom") {
    const uvdRows = await tx
      .select({ id: departments.id, name: departments.name })
      .from(userVisibleDepartments)
      .innerJoin(departments, eq(userVisibleDepartments.departmentId, departments.id))
      .where(eq(userVisibleDepartments.userId, user.id));
    visibleDepartments = sortDepartmentRefs(uvdRows.filter((d) => d.id !== user.departmentId));
  }

  const [counts] = await tx
    .select({
      unassignedProjectCount: sql<number>`COALESCE(SUM(CASE WHEN ${projects.departmentId} IS NULL THEN 1 ELSE 0 END), 0)`,
      assignedProjectCount: user.departmentId
        ? sql<number>`COALESCE(SUM(CASE WHEN ${projects.departmentId} = ${user.departmentId} THEN 1 ELSE 0 END), 0)`
        : sql<number>`0`,
    })
    .from(projects)
    .where(and(eq(projects.ownerId, user.id), isNull(projects.archivedAt)));

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
    passwordMode: user.passwordHash === null ? "shared" : "personal",
    department,
    teamViewScope: user.teamViewScope as TeamViewScope,
    visibleDepartments,
    unassignedProjectCount: Number(counts?.unassignedProjectCount ?? 0),
    assignedProjectCount: Number(counts?.assignedProjectCount ?? 0),
  };
}

export async function listDepartments(session: Session): Promise<DepartmentItem[]> {
  return accountTransaction(async (tx) => {
    const rows = await lockAccountUsers(tx, [session.userId]);
    const actor = await requireLockedAccountSession(tx, session, rows.get(session.userId));
    if (actor.role !== "admin") throw new AccountError("not_admin");

    const list = await tx
      .select({ id: departments.id, name: departments.name })
      .from(departments);
    if (list.length === 0) return [];

    const userAgg = await tx
      .select({
        departmentId: users.departmentId,
        memberCount: sql<number>`SUM(CASE WHEN ${users.archivedAt} IS NULL THEN 1 ELSE 0 END)`,
        archivedMemberCount: sql<number>`SUM(CASE WHEN ${users.archivedAt} IS NOT NULL THEN 1 ELSE 0 END)`,
      })
      .from(users)
      .where(isNotNull(users.departmentId))
      .groupBy(users.departmentId);

    const projectAgg = await tx
      .select({
        departmentId: projects.departmentId,
        projectCount: sql<number>`SUM(CASE WHEN ${projects.archivedAt} IS NULL THEN 1 ELSE 0 END)`,
        archivedProjectCount: sql<number>`SUM(CASE WHEN ${projects.archivedAt} IS NOT NULL THEN 1 ELSE 0 END)`,
      })
      .from(projects)
      .where(isNotNull(projects.departmentId))
      .groupBy(projects.departmentId);

    const userStats = new Map<string, { memberCount: number; archivedMemberCount: number }>();
    for (const row of userAgg) {
      if (!row.departmentId) continue;
      userStats.set(row.departmentId, {
        memberCount: Number(row.memberCount ?? 0),
        archivedMemberCount: Number(row.archivedMemberCount ?? 0),
      });
    }

    const projectStats = new Map<string, { projectCount: number; archivedProjectCount: number }>();
    for (const row of projectAgg) {
      if (!row.departmentId) continue;
      projectStats.set(row.departmentId, {
        projectCount: Number(row.projectCount ?? 0),
        archivedProjectCount: Number(row.archivedProjectCount ?? 0),
      });
    }

    return list
      .sort((a, b) => zhCollator.compare(a.name, b.name) || a.id.localeCompare(b.id))
      .map((d) => {
        const u = userStats.get(d.id);
        const p = projectStats.get(d.id);
        return {
          id: d.id,
          name: d.name,
          memberCount: u?.memberCount ?? 0,
          projectCount: p?.projectCount ?? 0,
          archivedMemberCount: u?.archivedMemberCount ?? 0,
          archivedProjectCount: p?.archivedProjectCount ?? 0,
        };
      });
  });
}

export async function createDepartment(
  session: Session,
  body: unknown,
  opts?: { preflightDone?: boolean },
): Promise<DepartmentItem> {
  if (!opts?.preflightDone) await assertAdminSessionPreflight(session);
  const name = parseDepartmentName(body);

  try {
    return await accountTransaction(async (tx) => {
      // 严守 departments → users DAG：先写 departments 再锁 users 复核管理员凭证；若非 admin 回滚撤回插入。
      const row: Department = await insertReturning(tx, departments, { name });
      const userRows = await lockAccountUsers(tx, [session.userId]);
      const actor = await requireLockedAccountSession(tx, session, userRows.get(session.userId));
      if (actor.role !== "admin") throw new AccountError("not_admin");
      return {
        id: row.id,
        name: row.name,
        memberCount: 0,
        projectCount: 0,
        archivedMemberCount: 0,
        archivedProjectCount: 0,
      };
    });
  } catch (error) {
    if (error instanceof AccountError && error.code === "department_name_taken") {
      await assertAdminSessionPreflight(session);
    }
    throw error;
  }
}

export async function renameDepartment(
  session: Session,
  did: string,
  body: unknown,
  opts?: { preflightDone?: boolean },
): Promise<DepartmentItem> {
  if (!opts?.preflightDone) await assertAdminSessionPreflight(session);
  if (!isUuid(did)) throw new AccountError("department_not_found");
  const name = parseDepartmentName(body);

  try {
    return await withDepartmentLockRecovery(session, () =>
      accountTransaction(async (tx) => {
        // 严守 departments → users DAG：先逐行锁并更新 departments，再锁 users 复核管理员凭证。
        await lockDepartments(tx, [did]);
        await tx
          .update(departments)
          .set({ name, updatedAt: new Date() })
          .where(eq(departments.id, did));

        const userRows = await lockAccountUsers(tx, [session.userId]);
        const actor = await requireLockedAccountSession(tx, session, userRows.get(session.userId));
        if (actor.role !== "admin") throw new AccountError("not_admin");

        const [userCounts] = await tx
          .select({
            memberCount: sql<number>`COALESCE(SUM(CASE WHEN ${users.archivedAt} IS NULL THEN 1 ELSE 0 END), 0)`,
            archivedMemberCount: sql<number>`COALESCE(SUM(CASE WHEN ${users.archivedAt} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
          })
          .from(users)
          .where(eq(users.departmentId, did));
        const [projectCounts] = await tx
          .select({
            projectCount: sql<number>`COALESCE(SUM(CASE WHEN ${projects.archivedAt} IS NULL THEN 1 ELSE 0 END), 0)`,
            archivedProjectCount: sql<number>`COALESCE(SUM(CASE WHEN ${projects.archivedAt} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
          })
          .from(projects)
          .where(eq(projects.departmentId, did));

        return {
          id: did,
          name,
          memberCount: Number(userCounts?.memberCount ?? 0),
          projectCount: Number(projectCounts?.projectCount ?? 0),
          archivedMemberCount: Number(userCounts?.archivedMemberCount ?? 0),
          archivedProjectCount: Number(projectCounts?.archivedProjectCount ?? 0),
        };
      }),
    );
  } catch (error) {
    if (error instanceof AccountError && error.code === "department_name_taken") {
      await assertAdminSessionPreflight(session);
    }
    throw error;
  }
}

export async function deleteDepartment(
  session: Session,
  did: string,
  opts?: { preflightDone?: boolean },
): Promise<void> {
  if (!opts?.preflightDone) await assertAdminSessionPreflight(session);
  if (!isUuid(did)) throw new AccountError("department_not_found");

  await withDepartmentLockRecovery(session, () =>
    accountTransaction(async (tx) => {
      // 1. 首句逐行锁目标部门
      await lockDepartments(tx, [did]);

      // 2. 检查活跃成员 / 活跃项目数：非零时仅锁 [actor] 验权抛 409，绝不锁活跃成员或项目行
      const [activeMemberRow] = await tx
        .select({ count: sql<number>`COUNT(*)` })
        .from(users)
        .where(and(eq(users.departmentId, did), isNull(users.archivedAt)));
      if (Number(activeMemberRow?.count ?? 0) > 0) {
        const actorRows = await lockAccountUsers(tx, [session.userId]);
        const actor = await requireLockedAccountSession(tx, session, actorRows.get(session.userId));
        if (actor.role !== "admin") throw new AccountError("not_admin");
        throw new AccountError("department_has_members");
      }

      const [activeProjectRow] = await tx
        .select({ count: sql<number>`COUNT(*)` })
        .from(projects)
        .where(and(eq(projects.departmentId, did), isNull(projects.archivedAt)));
      if (Number(activeProjectRow?.count ?? 0) > 0) {
        const actorRows = await lockAccountUsers(tx, [session.userId]);
        const actor = await requireLockedAccountSession(tx, session, actorRows.get(session.userId));
        if (actor.role !== "admin") throw new AccountError("not_admin");
        throw new AccountError("department_has_projects");
      }

      // 3. 查关联归档用户与 user_visible_departments 受影响用户，连同 actor 升序加锁
      const archivedUserRows = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.departmentId, did), isNotNull(users.archivedAt)));
      const archivedUserIds = archivedUserRows.map((r) => r.id);

      const uvdUserRows = await tx
        .select({ userId: userVisibleDepartments.userId })
        .from(userVisibleDepartments)
        .where(eq(userVisibleDepartments.departmentId, did));
      const affectedUvdUserIds = [...new Set(uvdUserRows.map((r) => r.userId))];

      const lockedUsers = await lockAccountUsers(tx, [
        session.userId,
        ...archivedUserIds,
        ...affectedUvdUserIds,
      ]);
      const actor = await requireLockedAccountSession(tx, session, lockedUsers.get(session.userId));
      if (actor.role !== "admin") throw new AccountError("not_admin");

      // 4. 复核已归档用户仍为归档状态（防并发意外复活）
      for (const archivedUid of archivedUserIds) {
        const u = lockedUsers.get(archivedUid);
        if (u && u.departmentId === did && u.archivedAt === null) {
          throw new AccountError("department_has_members");
        }
      }

      // 5. 解绑归档用户与归档项目的 department_id（先查 ID 再按 PK 更新，零归档时不碰二级索引 Gap Lock）
      if (archivedUserIds.length > 0) {
        await tx
          .update(users)
          .set({ departmentId: null })
          .where(
            and(
              inArray(users.id, archivedUserIds),
              eq(users.departmentId, did),
              isNotNull(users.archivedAt),
            ),
          );
      }
      const archivedProjectRows = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.departmentId, did), isNotNull(projects.archivedAt)));
      const archivedProjectIds = archivedProjectRows.map((r) => r.id).sort();
      if (archivedProjectIds.length > 0) {
        await tx
          .update(projects)
          .set({ departmentId: null })
          .where(
            and(
              inArray(projects.id, archivedProjectIds),
              eq(projects.departmentId, did),
              isNotNull(projects.archivedAt),
            ),
          );
      }

      // 6. 清理额外可见部门行并消除双管理员并发死锁（零 dept_idx 范围 DELETE Gap Lock）及 REPEATABLE READ 误降权：
      //    外层已持有 X(departments.did) 与 X(users.affectedUvdUserIds)，按升序逐用户加锁当前读该用户全部 uvd 行，
      //    再用完整复合 PK 精确删除 (uid, did)（仅 LOCK_REC_NOT_GAP），最后仅对确无剩余行的 custom 用户回退 own_dept。
      const sortedAffectedUvdUserIds = [...affectedUvdUserIds].sort();
      const toDowngrade: string[] = [];
      for (const affectedUid of sortedAffectedUvdUserIds) {
        const currentRows = await tx
          .select({ departmentId: userVisibleDepartments.departmentId })
          .from(userVisibleDepartments)
          .where(eq(userVisibleDepartments.userId, affectedUid))
          .for("update");
        const hasTarget = currentRows.some((r) => r.departmentId === did);
        if (hasTarget) {
          await tx
            .delete(userVisibleDepartments)
            .where(
              and(
                eq(userVisibleDepartments.userId, affectedUid),
                eq(userVisibleDepartments.departmentId, did),
              ),
            );
        }
        const remainingCount = currentRows.filter((r) => r.departmentId !== did).length;
        if (remainingCount === 0 && lockedUsers.get(affectedUid)?.teamViewScope === "custom") {
          toDowngrade.push(affectedUid);
        }
      }
      if (toDowngrade.length > 0) {
        await tx
          .update(users)
          .set({ teamViewScope: "own_dept" })
          .where(inArray(users.id, toDowngrade));
      }

      // 7. 删除部门（ON DELETE RESTRICT 兜底防遗漏）
      await tx.delete(departments).where(eq(departments.id, did));
    }),
  );
}

export async function setUserDepartment(
  session: Session,
  uid: string,
  body: unknown,
  opts?: { preflightDone?: boolean },
): Promise<SetUserDepartmentResult> {
  if (!opts?.preflightDone) await assertAdminSessionPreflight(session);
  if (!isUuid(uid)) throw new AccountError("not_found");
  const input = parseUserDepartment(body);

  return withDepartmentLockRecovery(session, () =>
    accountTransaction(async (tx) => {
      let lockedDept: Department | undefined;
      if (input.departmentId !== null) {
        const deptMap = await lockDepartments(tx, [input.departmentId]);
        lockedDept = deptMap.get(input.departmentId);
      }

      const lockedUsers = await lockAccountUsers(tx, [session.userId, uid]);
      const actor = await requireLockedAccountSession(tx, session, lockedUsers.get(session.userId));
      if (actor.role !== "admin") throw new AccountError("not_admin");

      const target = lockedUsers.get(uid);
      if (!target || target.archivedAt) throw new AccountError("not_found");

      let migratedProjectCount = 0;
      if (input.migrateUnassignedProjects) {
        if (target.departmentId !== null) {
          throw new AccountError("user_already_assigned");
        }
        const updateResult = await tx
          .update(projects)
          .set({ departmentId: input.departmentId })
          .where(
            and(
              eq(projects.ownerId, target.id),
              isNull(projects.departmentId),
              isNull(projects.archivedAt),
            ),
          );
        migratedProjectCount = extractAffectedRows(updateResult);
      }

      let nextTeamViewScope = target.teamViewScope as TeamViewScope;
      if (input.departmentId !== null && target.teamViewScope === "custom") {
        // 严格不变量：user_visible_departments 永不包含本人当前所属部门
        await tx
          .delete(userVisibleDepartments)
          .where(
            and(
              eq(userVisibleDepartments.userId, target.id),
              eq(userVisibleDepartments.departmentId, input.departmentId),
            ),
          );
        const remaining = await tx
          .select({ departmentId: userVisibleDepartments.departmentId })
          .from(userVisibleDepartments)
          .where(eq(userVisibleDepartments.userId, target.id))
          .limit(1)
          .for("update");
        if (remaining.length === 0) {
          nextTeamViewScope = "own_dept";
        }
      }

      await tx
        .update(users)
        .set({
          departmentId: input.departmentId,
          teamViewScope: nextTeamViewScope,
        })
        .where(eq(users.id, target.id));

      const updatedUser = await loadAdminAccountUser(
        tx,
        { ...target, departmentId: input.departmentId, teamViewScope: nextTeamViewScope },
        lockedDept ? { id: lockedDept.id, name: lockedDept.name } : null,
      );
      return { user: updatedUser, migratedProjectCount };
    }),
  );
}

export async function setUserTeamScope(
  session: Session,
  uid: string,
  body: unknown,
  opts?: { preflightDone?: boolean },
): Promise<SetUserTeamScopeResult> {
  if (!opts?.preflightDone) await assertAdminSessionPreflight(session);
  if (!isUuid(uid)) throw new AccountError("not_found");
  const input = parseUserTeamScope(body);

  return withDepartmentLockRecovery(session, () =>
    accountTransaction(async (tx) => {
      if (input.scope === "custom") {
        await lockDepartments(tx, input.departmentIds);
      }

      const lockedUsers = await lockAccountUsers(tx, [session.userId, uid]);
      const actor = await requireLockedAccountSession(tx, session, lockedUsers.get(session.userId));
      if (actor.role !== "admin") throw new AccountError("not_admin");

      const target = lockedUsers.get(uid);
      if (!target || target.archivedAt) throw new AccountError("not_found");

      if (target.role === "admin") {
        throw new AccountError("validation_error", "admin_scope_fixed");
      }

      const extraDeptIds =
        input.scope === "custom"
          ? input.departmentIds.filter((id) => id !== target.departmentId)
          : [];
      if (input.scope === "custom" && extraDeptIds.length === 0) {
        throw new AccountError("validation_error", "custom_requires_extra_department", {
          field: "departmentIds",
        });
      }

      await tx
        .update(users)
        .set({ teamViewScope: input.scope })
        .where(eq(users.id, target.id));

      // 按已有记录精确差量删增（逐条按完整复合 PK 删除），消除空表/无记录用户 DELETE 0 行产生的全表 Gap Lock 死锁。
      // 本 SELECT 是锁住 users(target) 后的首次普通读，在 REPEATABLE READ 下必然可见所有已提交变更。
      const existingUvd = await tx
        .select({ departmentId: userVisibleDepartments.departmentId })
        .from(userVisibleDepartments)
        .where(eq(userVisibleDepartments.userId, target.id));
      const existingSet = new Set(existingUvd.map((r) => r.departmentId));
      const desiredSet = new Set(extraDeptIds);

      const toDelete = [...existingSet].filter((id) => !desiredSet.has(id)).sort();
      for (const deptId of toDelete) {
        await tx
          .delete(userVisibleDepartments)
          .where(
            and(
              eq(userVisibleDepartments.userId, target.id),
              eq(userVisibleDepartments.departmentId, deptId),
            ),
          );
      }

      const toInsert = [...desiredSet].filter((id) => !existingSet.has(id)).sort();
      if (toInsert.length > 0) {
        await tx
          .insert(userVisibleDepartments)
          .values(toInsert.map((departmentId) => ({ userId: target.id, departmentId })));
      }

      const updatedUser = await loadAdminAccountUser(tx, {
        ...target,
        teamViewScope: input.scope,
      });
      return { user: updatedUser };
    }),
  );
}
