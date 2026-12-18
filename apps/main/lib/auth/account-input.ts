import { isUuid, RESERVED_DEPARTMENT_NAME, type TeamViewScope } from "@prd-lab/core";
import { isValidPersonalPassword } from "./credentials";
import { AccountError } from "./account-errors";

const FORBIDDEN_DEPARTMENT_NAME_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const TEAM_VIEW_SCOPES = new Set<string>(["own_dept", "custom", "all"]);
const MAX_CUSTOM_VISIBLE_DEPARTMENTS = 100;
const MAX_RAW_DEPARTMENT_IDS_LENGTH = 500;

export async function readAccountBody(request: Request): Promise<unknown> {
  try { return await request.json(); }
  catch { throw new AccountError("validation_error", "invalid JSON"); }
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AccountError("validation_error", "body must be JSON object");
  }
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new AccountError("validation_error", "unknown_fields");
  }
  return body;
}

function name(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if ([...normalized].length < 1 || [...normalized].length > 64 || normalized.includes("@")) {
    throw new AccountError("validation_error", "invalid_name", { field: "name" });
  }
  return normalized;
}

function email(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (normalized.length > 255 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(normalized)) {
    throw new AccountError("validation_error", "invalid_email", { field: "email" });
  }
  return normalized;
}

function password(value: unknown, confirmation: unknown, field = "password"): string {
  if (!isValidPersonalPassword(value)) {
    throw new AccountError("validation_error", "invalid_password", { field });
  }
  if (value !== confirmation) {
    throw new AccountError("validation_error", "password_mismatch", { field: "confirmPassword" });
  }
  return value;
}

export function parseRegistration(value: unknown) {
  const b = fields(value, ["name", "email", "password", "confirmPassword"]);
  return { name: name(b.name), email: email(b.email), password: password(b.password, b.confirmPassword) };
}

export function parseProfile(value: unknown): { name?: string; email?: string } {
  const b = fields(value, ["name", "email"]);
  if (!Object.keys(b).length) throw new AccountError("validation_error", "no_fields");
  return { ...("name" in b ? { name: name(b.name) } : {}), ...("email" in b ? { email: email(b.email) } : {}) };
}

export function parsePasswordChange(value: unknown) {
  const b = fields(value, ["currentPassword", "newPassword", "confirmPassword"]);
  if (typeof b.currentPassword !== "string") throw new AccountError("validation_error", "current_password_required");
  return { currentPassword: b.currentPassword, newPassword: password(b.newPassword, b.confirmPassword, "newPassword") };
}

export function parsePasswordReset(value: unknown): boolean {
  const b = fields(value, ["revokeApiTokens"]);
  if (b.revokeApiTokens !== undefined && typeof b.revokeApiTokens !== "boolean") {
    throw new AccountError("validation_error", "invalid_revoke_api_tokens", { field: "revokeApiTokens" });
  }
  return b.revokeApiTokens === true;
}

export function parseDepartmentName(value: unknown): string {
  const b = fields(value, ["name"]);
  if (typeof b.name !== "string" || FORBIDDEN_DEPARTMENT_NAME_CHARS.test(b.name)) {
    throw new AccountError("validation_error", "invalid_department_name", { field: "name" });
  }
  const normalized = b.name.trim();
  const len = [...normalized].length;
  if (len < 1 || len > 64) {
    throw new AccountError("validation_error", "invalid_department_name", { field: "name" });
  }
  if (normalized === RESERVED_DEPARTMENT_NAME) {
    throw new AccountError("validation_error", "reserved_department_name", { field: "name" });
  }
  return normalized;
}

export function parseUserDepartment(value: unknown): {
  departmentId: string | null;
  migrateUnassignedProjects: boolean;
} {
  const b = fields(value, ["departmentId", "migrateUnassignedProjects"]);
  if (!("departmentId" in b)) {
    throw new AccountError("validation_error", "invalid_department_id", { field: "departmentId" });
  }
  let departmentId: string | null;
  if (b.departmentId === null) {
    departmentId = null;
  } else if (typeof b.departmentId === "string" && isUuid(b.departmentId)) {
    departmentId = b.departmentId;
  } else {
    throw new AccountError("validation_error", "invalid_department_id", { field: "departmentId" });
  }
  if (b.migrateUnassignedProjects !== undefined && typeof b.migrateUnassignedProjects !== "boolean") {
    throw new AccountError("validation_error", "invalid_migrate_unassigned_projects", {
      field: "migrateUnassignedProjects",
    });
  }
  const migrateUnassignedProjects = b.migrateUnassignedProjects === true;
  if (migrateUnassignedProjects && departmentId === null) {
    throw new AccountError("validation_error", "invalid_migrate_unassigned_projects", {
      field: "migrateUnassignedProjects",
    });
  }
  return { departmentId, migrateUnassignedProjects };
}

export function parseUserTeamScope(value: unknown): {
  scope: TeamViewScope;
  departmentIds: string[];
} {
  const b = fields(value, ["scope", "departmentIds"]);
  if (typeof b.scope !== "string" || !TEAM_VIEW_SCOPES.has(b.scope)) {
    throw new AccountError("validation_error", "invalid_team_view_scope", { field: "scope" });
  }
  const scope = b.scope as TeamViewScope;
  if (scope === "custom") {
    if (!Array.isArray(b.departmentIds)) {
      throw new AccountError("validation_error", "invalid_department_id", { field: "departmentIds" });
    }
    if (b.departmentIds.length === 0) {
      throw new AccountError("validation_error", "custom_requires_extra_department", { field: "departmentIds" });
    }
    if (b.departmentIds.length > MAX_RAW_DEPARTMENT_IDS_LENGTH) {
      throw new AccountError("validation_error", "invalid_department_id", { field: "departmentIds" });
    }
    const seen = new Set<string>();
    for (const item of b.departmentIds) {
      if (typeof item !== "string" || !isUuid(item)) {
        throw new AccountError("validation_error", "invalid_department_id", { field: "departmentIds" });
      }
      seen.add(item);
    }
    const uniqueIds = [...seen];
    if (uniqueIds.length < 1 || uniqueIds.length > MAX_CUSTOM_VISIBLE_DEPARTMENTS) {
      throw new AccountError("validation_error", "invalid_department_id", { field: "departmentIds" });
    }
    return { scope, departmentIds: uniqueIds };
  }
  if (b.departmentIds !== undefined) {
    if (!Array.isArray(b.departmentIds) || b.departmentIds.length > 0) {
      throw new AccountError("validation_error", "invalid_department_id", { field: "departmentIds" });
    }
  }
  return { scope, departmentIds: [] };
}

export function parseUserRole(value: unknown): "admin" | "editor" {
  const b = fields(value, ["role"]);
  if (b.role !== "admin" && b.role !== "editor") {
    throw new AccountError("validation_error", "invalid_role", { field: "role" });
  }
  return b.role;
}
