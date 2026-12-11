import { and, eq, isNull } from "drizzle-orm";
import { apiTokens, db, users, type User } from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard";
import { checkCsrf } from "@/lib/api/csrf";
import { AccountError } from "./account-errors";
import { AuthenticationUnavailableError } from "./errors";
import {
  extractSqlMessage,
  isPgError,
  PG_FOREIGN_KEY_REFERENCED,
  PG_UNIQUE_VIOLATION,
} from "@/lib/api/pg-errors";

export type AccountTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * 内部哨兵错误：lockDepartments 发现某个部门 ID 命中 0 行时立刻抛出以中止并回滚事务（释放 Gap Lock）。
 * 由事务外层捕获并无锁复核管理员身份后再决定返回 401 / 403 / 404。
 */
export class DepartmentMissingError extends Error {
  constructor(public readonly departmentId: string) {
    super(`department_missing:${departmentId}`);
  }
}

export function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export function assertSameOriginCsrf(request: Request): void {
  const verdict = checkCsrf({
    method: request.method,
    pathname: new URL(request.url).pathname,
    headers: request.headers,
  });
  if (!verdict.ok) {
    throw new AccountError("cross_site_request", "请求来源不是本站，已拒绝", {
      reason: verdict.reason,
    });
  }
}

/**
 * 无锁主键点查管理员身份（用于所有 /api/v1/admin/** 写路由在参数校验/进入事务之前快拦，
 * 以及 lockDepartments 缺行回滚后的事务外身份复核）：零行锁且彻底消除 400/404 Oracle。
 */
export async function assertAdminSessionPreflight(session: Session): Promise<void> {
  let user: Pick<User, "id" | "role" | "archivedAt" | "credentialVersion"> | undefined;
  let tokenValid = true;
  try {
    const [row] = await db
      .select({
        id: users.id,
        role: users.role,
        archivedAt: users.archivedAt,
        credentialVersion: users.credentialVersion,
      })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);
    user = row;
    if (user && !user.archivedAt && session.tokenId !== undefined) {
      const [token] = await db
        .select({ id: apiTokens.id })
        .from(apiTokens)
        .where(
          and(
            eq(apiTokens.id, session.tokenId),
            eq(apiTokens.userId, user.id),
            isNull(apiTokens.revokedAt),
          ),
        )
        .limit(1);
      tokenValid = Boolean(token);
    }
  } catch (error) {
    throw new AuthenticationUnavailableError({ cause: error });
  }
  if (!user || user.id !== session.userId || user.archivedAt) {
    throw new AccountError("unauthorized");
  }
  if (session.tokenId !== undefined) {
    if (!tokenValid) throw new AccountError("unauthorized");
  } else if (!Number.isInteger(session.credentialVersion) || session.credentialVersion !== user.credentialVersion) {
    throw new AccountError("unauthorized");
  }
  if (user.role !== "admin") {
    throw new AccountError("not_admin");
  }
}

/** Reset can lock two accounts: always acquire users by stable ID order before any token row. Never JOIN departments. */
export async function lockAccountUsers(tx: AccountTransaction, ids: string[]): Promise<Map<string, User>> {
  const rows = new Map<string, User>();
  for (const id of [...new Set(ids)].sort()) {
    const [user] = await tx.select().from(users).where(eq(users.id, id)).limit(1).for("update");
    if (user) rows.set(id, user);
  }
  return rows;
}

/** Call only after locking the actor's users row. A current read is essential under REPEATABLE READ. */
export async function requireLockedAccountSession(tx: AccountTransaction, session: Session, user: User | undefined): Promise<User> {
  if (!user || user.id !== session.userId || user.archivedAt) throw new AccountError("unauthorized");
  if (session.tokenId !== undefined) {
    const [token] = await tx.select({ id: apiTokens.id }).from(apiTokens)
      .where(and(eq(apiTokens.id, session.tokenId), eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)))
      .limit(1).for("update");
    if (!token) throw new AccountError("unauthorized");
  } else if (!Number.isInteger(session.credentialVersion) || session.credentialVersion !== user.credentialVersion) {
    throw new AccountError("unauthorized");
  }
  return user;
}

/** Map known unique / foreign-key constraint errors; never guess which field failed or expose SQL. */
export async function accountTransaction<T>(work: (tx: AccountTransaction) => Promise<T>): Promise<T> {
  try { return await db.transaction(work); }
  catch (error) {
    if (
      error instanceof AccountError ||
      error instanceof AuthenticationUnavailableError ||
      error instanceof DepartmentMissingError
    ) {
      throw error;
    }
    if (isPgError(error, PG_UNIQUE_VIOLATION)) {
      const msg = extractSqlMessage(error);
      if (msg.includes("users_name_unique")) throw new AccountError("name_taken", "name_taken", { field: "name" });
      if (msg.includes("users_email_unique")) throw new AccountError("email_taken", "email_taken", { field: "email" });
      if (msg.includes("departments_name_unique")) {
        throw new AccountError("department_name_taken", "department_name_taken", { field: "name" });
      }
    }
    if (isPgError(error, PG_FOREIGN_KEY_REFERENCED)) {
      const msg = extractSqlMessage(error);
      if (msg.includes("users_department_id_departments_id_fk")) {
        throw new AccountError("department_has_members");
      }
      if (msg.includes("projects_department_id_departments_id_fk")) {
        throw new AccountError("department_has_projects");
      }
    }
    throw new AuthenticationUnavailableError({ cause: error });
  }
}
