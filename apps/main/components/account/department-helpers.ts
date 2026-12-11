import { compareDepartmentNames } from "@prd-lab/core/departments";
import type { AccountUser, AdminAccountUser, DepartmentRef } from "@/lib/api-client";

export const UNASSIGNED_DEPT_NAME = "未归属";

const FORBIDDEN_DEPT_NAME_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export function sortDepartmentsByName<T extends { name: string }>(departments: readonly T[]): T[] {
  return [...departments].sort((a, b) => compareDepartmentNames(a.name, b.name));
}

export function validateDepartmentName(
  raw: string,
  existingDepartments: readonly { id: string; name: string }[],
  excludeId: string | null = null,
): string | null {
  const trimmed = raw.trim();
  const len = [...trimmed].length;
  if (len < 1 || len > 64) {
    return "部门名称需为 1–64 个字符";
  }
  if (FORBIDDEN_DEPT_NAME_CHARS.test(trimmed)) {
    return "部门名称不能包含控制或不可见字符";
  }
  if (trimmed === UNASSIGNED_DEPT_NAME) {
    return "「未归属」为系统保留名称，不能作为部门名";
  }
  const normalized = trimmed.toLowerCase();
  if (
    existingDepartments.some(
      (dept) => dept.id !== excludeId && dept.name.trim().toLowerCase() === normalized,
    )
  ) {
    return "该部门名称已存在";
  }
  return null;
}

export function getExtraVisibleDepartments(
  user: Pick<AccountUser, "department" | "teamViewScope" | "visibleDepartments">,
): DepartmentRef[] {
  if (user.teamViewScope !== "custom") return [];
  const ownId = user.department?.id ?? null;
  const deduped = new Map<string, DepartmentRef>();
  for (const dept of user.visibleDepartments ?? []) {
    if (dept.id !== ownId) deduped.set(dept.id, dept);
  }
  return sortDepartmentsByName([...deduped.values()]);
}

export type TeamScopeBadge = {
  label: string;
  title: string;
  tone: "admin" | "all" | "custom" | "own";
};

export function formatTeamScopeBadge(
  user: Pick<AccountUser, "role" | "teamViewScope" | "department" | "visibleDepartments">,
): TeamScopeBadge {
  if (user.role === "admin") {
    return {
      label: "全部部门（管理员默认）",
      title: "站点管理员固定拥有全部部门可见权，不可调整",
      tone: "admin",
    };
  }
  if (user.teamViewScope === "all") {
    return {
      label: "全部部门",
      title: "可查看全站所有部门（含未归属）及未来新增部门的团队项目，不授予站点管理员权限",
      tone: "all",
    };
  }
  if (user.teamViewScope === "custom") {
    const extras = getExtraVisibleDepartments(user);
    if (extras.length > 0) {
      const extraNames = extras.map((d) => d.name).join("、");
      return {
        label: `多部门 (+${extras.length})`,
        title: user.department
          ? `本部门（${user.department.name}）+ 额外可见：${extraNames}`
          : `指定部门：${extraNames}`,
        tone: "custom",
      };
    }
  }
  return {
    label: "仅本部门",
    title: user.department
      ? `仅可查看「${user.department.name}」的团队项目`
      : "当前未归属，仅可查看本人项目",
    tone: "own",
  };
}

export function formatProfileTeamScope(
  user: Pick<AccountUser, "role" | "teamViewScope" | "department" | "visibleDepartments">,
): string {
  if (user.role === "admin") return "全部部门（管理员默认）";
  if (user.teamViewScope === "all") return "全部部门（含未归属）";
  if (user.teamViewScope === "custom") {
    const extras = getExtraVisibleDepartments(user);
    if (extras.length > 0) {
      const names = extras.map((d) => d.name).join("、");
      return user.department ? `本部门 + 额外可见：${names}` : `指定部门：${names}`;
    }
  }
  return "仅本部门";
}

export type DepartmentChangePlan =
  | { kind: "noop" }
  | {
      kind: "immediate";
      targetDepartmentId: string;
      targetDepartmentName: string;
      migrateUnassignedProjects: false;
    }
  | {
      kind: "first_assign";
      targetDepartmentId: string;
      targetDepartmentName: string;
      unassignedProjectCount: number;
      defaultMigrate: true;
      extraVisibleDepartments: DepartmentRef[];
      overlapsExtra: boolean;
      willFallbackToOwnDept: boolean;
    }
  | {
      kind: "transfer";
      fromDepartmentId: string;
      fromDepartmentName: string;
      targetDepartmentId: string | null;
      targetDepartmentName: string;
      assignedProjectCount: number;
      extraVisibleDepartments: DepartmentRef[];
      overlapsExtra: boolean;
      willFallbackToOwnDept: boolean;
    };

export function planDepartmentChange(
  user: Pick<
    AdminAccountUser,
    | "department"
    | "teamViewScope"
    | "visibleDepartments"
    | "unassignedProjectCount"
    | "assignedProjectCount"
  >,
  nextDepartmentId: string | null,
  departments: readonly { id: string; name: string }[],
): DepartmentChangePlan {
  const currentId = user.department?.id ?? null;
  if (currentId === nextDepartmentId) {
    return { kind: "noop" };
  }

  const targetDept = nextDepartmentId
    ? departments.find((d) => d.id === nextDepartmentId) ?? null
    : null;
  const targetDepartmentName = targetDept?.name ?? UNASSIGNED_DEPT_NAME;
  const extraVisibleDepartments = getExtraVisibleDepartments(user);
  const overlapsExtra =
    nextDepartmentId !== null &&
    extraVisibleDepartments.some((d) => d.id === nextDepartmentId);
  const willFallbackToOwnDept = overlapsExtra && extraVisibleDepartments.length === 1;

  if (currentId === null && nextDepartmentId !== null) {
    if (user.unassignedProjectCount === 0) {
      return {
        kind: "immediate",
        targetDepartmentId: nextDepartmentId,
        targetDepartmentName,
        migrateUnassignedProjects: false,
      };
    }
    return {
      kind: "first_assign",
      targetDepartmentId: nextDepartmentId,
      targetDepartmentName,
      unassignedProjectCount: user.unassignedProjectCount,
      defaultMigrate: true,
      extraVisibleDepartments,
      overlapsExtra,
      willFallbackToOwnDept,
    };
  }

  return {
    kind: "transfer",
    fromDepartmentId: user.department!.id,
    fromDepartmentName: user.department!.name,
    targetDepartmentId: nextDepartmentId,
    targetDepartmentName: nextDepartmentId === null ? UNASSIGNED_DEPT_NAME : targetDepartmentName,
    assignedProjectCount: user.assignedProjectCount,
    extraVisibleDepartments,
    overlapsExtra,
    willFallbackToOwnDept,
  };
}

export function filterAdminUsers(
  users: readonly AdminAccountUser[],
  deptFilter: string,
  search: string,
): AdminAccountUser[] {
  const keyword = search.trim().toLowerCase();
  return users.filter((user) => {
    if (deptFilter === "unassigned") {
      if (user.department !== null) return false;
    } else if (deptFilter) {
      if (user.department?.id !== deptFilter) return false;
    }
    if (!keyword) return true;
    return (
      user.name.toLowerCase().includes(keyword) ||
      (user.email ?? "").toLowerCase().includes(keyword)
    );
  });
}
