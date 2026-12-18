import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  apiTokens,
  compareDepartmentNames,
  departments,
  hashPassword,
  isUuid,
  projects,
  userVisibleDepartments,
  users,
  type DepartmentRef,
  type TeamViewScope,
  type User,
} from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard";
import type { SetUserRoleResult } from "@/lib/api-client";
import { insertReturning } from "@/lib/db/insert-returning";
import { AccountError } from "./account-errors";
import {
  parsePasswordChange,
  parsePasswordReset,
  parseProfile,
  parseRegistration,
  parseUserRole,
} from "./account-input";
import {
  accountTransaction,
  assertAdminSessionPreflight,
  lockAccountUsers,
  requireLockedAccountSession,
  type AccountTransaction,
} from "./account-session";
import { verifyAccountPassword } from "./credentials";
import { loadAdminAccountUser } from "./departments";

export const RESET_PASSWORD = "600109";

function sortDepartmentRefs(refs: DepartmentRef[]): DepartmentRef[] {
  return [...refs].sort((a, b) => compareDepartmentNames(a.name, b.name) || a.id.localeCompare(b.id));
}

export function accountProfile(
  user: User,
  department: DepartmentRef | null = null,
  visibleDepartments: DepartmentRef[] = [],
) {
  return {
    id: user.id, name: user.name, email: user.email, role: user.role,
    createdAt: user.createdAt, passwordMode: user.passwordHash === null ? "shared" as const : "personal" as const,
    passwordChangedAt: user.passwordChangedAt,
    department,
    teamViewScope: (user.teamViewScope ?? "own_dept") as TeamViewScope,
    visibleDepartments,
  };
}

async function actor(tx: AccountTransaction, session: Session) {
  const rows = await lockAccountUsers(tx, [session.userId]);
  return requireLockedAccountSession(tx, session, rows.get(session.userId));
}

/** 锁住用户后通过独立无锁查询加载部门与额外可见部门（绝不 JOIN 锁）。 */
async function loadUserDepartmentContext(
  tx: AccountTransaction,
  user: Pick<User, "id" | "departmentId" | "teamViewScope">,
): Promise<{ department: DepartmentRef | null; visibleDepartments: DepartmentRef[] }> {
  let department: DepartmentRef | null = null;
  if (user.departmentId) {
    const [dept] = await tx
      .select({ id: departments.id, name: departments.name })
      .from(departments)
      .where(eq(departments.id, user.departmentId))
      .limit(1);
    department = dept ?? null;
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

  return { department, visibleDepartments };
}

export async function registerAccount(body: unknown) {
  const input = parseRegistration(body);
  const passwordHash = await hashPassword(input.password);
  const user = await accountTransaction(async (tx) => {
    const row: User = await insertReturning(tx, users, {
      name: input.name, email: input.email, passwordHash, role: "editor", passwordChangedAt: new Date(),
    });
    return accountProfile(row, null, []);
  });
  return { user, password: input.password };
}

export async function getAccountProfile(session: Session) {
  return accountTransaction(async (tx) => {
    const user = await actor(tx, session);
    const { department, visibleDepartments } = await loadUserDepartmentContext(tx, user);
    return accountProfile(user, department, visibleDepartments);
  });
}

export async function updateAccountProfile(session: Session, body: unknown) {
  const changes = parseProfile(body);
  return accountTransaction(async (tx) => {
    const user = await actor(tx, session);
    await tx.update(users).set(changes).where(eq(users.id, user.id));
    const { department, visibleDepartments } = await loadUserDepartmentContext(tx, user);
    return accountProfile({ ...user, ...changes }, department, visibleDepartments);
  });
}

function passwordUpdate(passwordHash: string, now: Date) {
  return {
    passwordHash, passwordChangedAt: now, credentialVersion: sql`${users.credentialVersion} + 1`,
    failedLoginCount: 0, loginFailureWindowStartedAt: null, loginLockedUntil: null,
  };
}

export async function changeAccountPassword(session: Session, body: unknown) {
  const input = parsePasswordChange(body);
  return accountTransaction(async (tx) => {
    const user = await actor(tx, session);
    // Login throttling is not applied to this authenticated change-password operation.
    if (!await verifyAccountPassword(input.currentPassword, user.passwordHash)) {
      throw new AccountError("validation_error", "current_password_invalid", { field: "currentPassword" });
    }
    await tx.update(users).set(passwordUpdate(await hashPassword(input.newPassword), new Date())).where(eq(users.id, user.id));
    // Used only by the server-side reauthentication call, never serialized into the response.
    return { identifier: user.name, password: input.newPassword };
  });
}

export async function listAccounts(session: Session) {
  return accountTransaction(async (tx) => {
    const user = await actor(tx, session);
    if (user.role !== "admin") throw new AccountError("not_admin");
    const rows = await tx.select({
      id: users.id, name: users.name, email: users.email, role: users.role, createdAt: users.createdAt,
      departmentId: users.departmentId,
      teamViewScope: users.teamViewScope,
      passwordMode: sql<"shared" | "personal">`CASE WHEN ${users.passwordHash} IS NULL THEN 'shared' ELSE 'personal' END`,
    }).from(users).where(isNull(users.archivedAt)).orderBy(desc(users.createdAt), desc(users.id));

    if (rows.length === 0) return [];

    const deptRows = await tx.select({ id: departments.id, name: departments.name }).from(departments);
    const deptById = new Map<string, DepartmentRef>(deptRows.map((d) => [d.id, d]));

    const customUserIds = rows.filter((r) => r.teamViewScope === "custom").map((r) => r.id);
    const visibleByUser = new Map<string, DepartmentRef[]>();
    if (customUserIds.length > 0) {
      const uvdRows = await tx
        .select({ userId: userVisibleDepartments.userId, departmentId: userVisibleDepartments.departmentId })
        .from(userVisibleDepartments)
        .where(inArray(userVisibleDepartments.userId, customUserIds));
      for (const uvd of uvdRows) {
        const dept = deptById.get(uvd.departmentId);
        if (!dept) continue;
        const list = visibleByUser.get(uvd.userId) ?? [];
        list.push(dept);
        visibleByUser.set(uvd.userId, list);
      }
    }

    const projectAgg = await tx
      .select({
        ownerId: projects.ownerId,
        departmentId: projects.departmentId,
        count: sql<number>`COUNT(*)`,
      })
      .from(projects)
      .where(isNull(projects.archivedAt))
      .groupBy(projects.ownerId, projects.departmentId);

    const unassignedByOwner = new Map<string, number>();
    const assignedByOwnerDept = new Map<string, number>();
    for (const row of projectAgg) {
      const count = Number(row.count ?? 0);
      if (row.departmentId === null) {
        unassignedByOwner.set(row.ownerId, (unassignedByOwner.get(row.ownerId) ?? 0) + count);
      } else {
        assignedByOwnerDept.set(`${row.ownerId}:${row.departmentId}`, count);
      }
    }

    return rows.map(({ departmentId, ...row }) => ({
      ...row,
      teamViewScope: row.teamViewScope as TeamViewScope,
      department: departmentId ? (deptById.get(departmentId) ?? null) : null,
      visibleDepartments:
        row.teamViewScope === "custom"
          ? sortDepartmentRefs((visibleByUser.get(row.id) ?? []).filter((d) => d.id !== departmentId))
          : [],
      unassignedProjectCount: unassignedByOwner.get(row.id) ?? 0,
      assignedProjectCount: departmentId ? (assignedByOwnerDept.get(`${row.id}:${departmentId}`) ?? 0) : 0,
    }));
  });
}

export async function resetAccountPassword(session: Session, targetId: string, body: unknown) {
  const revokeApiTokens = parsePasswordReset(body);
  return accountTransaction(async (tx) => {
    const rows = await lockAccountUsers(tx, [session.userId, targetId]);
    const user = await requireLockedAccountSession(tx, session, rows.get(session.userId));
    if (user.role !== "admin") throw new AccountError("not_admin");
    if (targetId === user.id) throw new AccountError("validation_error", "cannot_reset_self");
    const target = rows.get(targetId);
    if (!target || target.archivedAt) throw new AccountError("not_found");
    const now = new Date();
    await tx.update(users).set(passwordUpdate(await hashPassword(RESET_PASSWORD), now)).where(eq(users.id, targetId));
    if (revokeApiTokens) {
      await tx.update(apiTokens).set({ revokedAt: now }).where(and(eq(apiTokens.userId, targetId), isNull(apiTokens.revokedAt)));
    }
    return { user: { id: target.id, name: target.name, email: target.email }, password: RESET_PASSWORD, apiTokensRevoked: revokeApiTokens };
  });
}

export async function setUserRole(
  session: Session,
  targetId: string,
  body: unknown,
  opts?: { preflightDone?: boolean },
): Promise<SetUserRoleResult> {
  if (!opts?.preflightDone) await assertAdminSessionPreflight(session);
  if (!isUuid(targetId)) throw new AccountError("not_found");
  const nextRole = parseUserRole(body);

  return accountTransaction(async (tx) => {
    if (nextRole === "admin") {
      const rows = await lockAccountUsers(tx, [session.userId, targetId]);
      const currentActor = await requireLockedAccountSession(tx, session, rows.get(session.userId));
      if (currentActor.role !== "admin") throw new AccountError("not_admin");

      const target = rows.get(targetId);
      if (!target || target.archivedAt) throw new AccountError("not_found");

      if (target.role === "admin") {
        return { user: await loadAdminAccountUser(tx, target), unchanged: true };
      }

      if (target.passwordHash === null) {
        throw new AccountError("validation_error", "admin_requires_personal_password", {
          field: "role",
        });
      }

      await tx.update(users).set({ role: "admin" }).where(eq(users.id, target.id));
      return {
        user: await loadAdminAccountUser(tx, { ...target, role: "admin" }),
        unchanged: false,
      };
    }

    // 降级为 editor：先做非锁定普通快照读拿到当前活跃管理员 ID（严禁对无索引 users.role 加 FOR UPDATE），
    // 再按主键 UUID 升序逐行 FOR UPDATE（全 type=const，零 Gap Lock）并按当前读复核活跃管理员数。
    const snapshotAdmins = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "admin"), isNull(users.archivedAt)));
    const snapshotAdminIds = snapshotAdmins.map((r) => r.id);

    const rows = await lockAccountUsers(tx, [session.userId, targetId, ...snapshotAdminIds]);
    const currentActor = await requireLockedAccountSession(tx, session, rows.get(session.userId));
    if (currentActor.role !== "admin") throw new AccountError("not_admin");

    const target = rows.get(targetId);
    if (!target || target.archivedAt) throw new AccountError("not_found");

    if (target.role === "editor") {
      return { user: await loadAdminAccountUser(tx, target), unchanged: true };
    }

    const activeAdminCount = [...rows.values()].filter(
      (u) => u.archivedAt === null && u.role === "admin",
    ).length;
    if (activeAdminCount <= 1) {
      throw new AccountError("cannot_demote_last_admin");
    }

    await tx.update(users).set({ role: "editor" }).where(eq(users.id, target.id));
    return {
      user: await loadAdminAccountUser(tx, { ...target, role: "editor" }),
      unchanged: false,
    };
  });
}
