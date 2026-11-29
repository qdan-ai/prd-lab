import { and, desc, eq, inArray, ne } from "drizzle-orm";
import {
  apiTokens,
  collabFinalAttempts,
  collabVersions,
  db,
  hashApiToken,
  users,
  type CollabFinalAttempt,
  type CollabVersion,
} from "@prd-lab/core";

/**
 * gateway 的数据库读取。状态写入集中在 finalize.ts（条件更新 + rev+1）。
 */

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Q = typeof db | Tx;

/** drizzle mysql2 的 UPDATE/INSERT 结果第一项是 ResultSetHeader。 */
export function affectedRows(res: unknown): number {
  const head = Array.isArray(res) ? res[0] : res;
  return (head as { affectedRows?: number } | undefined)?.affectedRows ?? 0;
}

export function isDupKey(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e; i++) {
    if ((e as { errno?: number }).errno === 1062) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export type TokenUser = { userId: string; userName: string; tokenId: string };

/**
 * 令牌认证：与 apps/main/lib/api/auth-guard.ts（tryBearerSession）同一规则——
 * hashApiToken → api_tokens 未撤销 → users 未归档且角色合法；命中后更新 last_used_at。
 * 不改 auth-guard.ts（设计 D13），接受这部分重复。
 */
export async function authenticateToken(plain: string): Promise<TokenUser | null> {
  if (!/^prd_[A-Za-z0-9_-]{8,128}$/.test(plain)) return null;
  const hash = hashApiToken(plain);
  const [row] = await db
    .select({
      tokenId: apiTokens.id,
      userId: apiTokens.userId,
      revokedAt: apiTokens.revokedAt,
      userName: users.name,
      role: users.role,
      archivedAt: users.archivedAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(eq(apiTokens.tokenHash, hash))
    .limit(1);
  if (!row || row.revokedAt || row.archivedAt) return null;
  if (row.role !== "admin" && row.role !== "editor") return null;
  await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.tokenId));
  return { userId: row.userId, userName: row.userName, tokenId: row.tokenId };
}

export async function getVersion(q: Q, versionId: string, lock = false): Promise<CollabVersion | null> {
  const base = q.select().from(collabVersions).where(eq(collabVersions.id, versionId)).limit(1);
  const rows = lock ? await base.for("update") : await base;
  return rows[0] ?? null;
}

export async function getVersionsByIds(projectId: string, ids: string[]): Promise<CollabVersion[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(collabVersions)
    .where(and(eq(collabVersions.projectId, projectId), inArray(collabVersions.id, ids)));
}

export async function getDraftsOf(projectId: string, authorId: string): Promise<Array<{ id: string; number: string }>> {
  return db
    .select({ id: collabVersions.id, number: collabVersions.number })
    .from(collabVersions)
    .where(and(eq(collabVersions.projectId, projectId), eq(collabVersions.authorId, authorId), eq(collabVersions.state, "draft")))
    .limit(5);
}

export async function getUserName(q: Q, userId: string): Promise<string> {
  const [row] = await q.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.name ?? userId;
}

/** 系列当前定稿：该系列最新一次成功定稿的提交（从 done 记录推导，设计 T3）。 */
export async function seriesFinalOid(q: Q, projectId: string, seriesId: string): Promise<string | null> {
  const [row] = await q
    .select({ newOid: collabFinalAttempts.newOid })
    .from(collabFinalAttempts)
    .innerJoin(collabVersions, eq(collabVersions.id, collabFinalAttempts.versionId))
    .where(
      and(
        eq(collabFinalAttempts.projectId, projectId),
        eq(collabFinalAttempts.state, "done"),
        eq(collabVersions.seriesId, seriesId),
      ),
    )
    .orderBy(desc(collabFinalAttempts.finishedAt), desc(collabFinalAttempts.createdAt))
    .limit(1);
  return row?.newOid ?? null;
}

/** 其他系列的全部定稿提交（维护线防混入用）。 */
export async function otherSeriesFinals(q: Q, projectId: string, seriesId: string): Promise<string[]> {
  const rows = await q
    .select({ newOid: collabFinalAttempts.newOid })
    .from(collabFinalAttempts)
    .innerJoin(collabVersions, eq(collabVersions.id, collabFinalAttempts.versionId))
    .where(
      and(
        eq(collabFinalAttempts.projectId, projectId),
        eq(collabFinalAttempts.state, "done"),
        ne(collabVersions.seriesId, seriesId),
      ),
    );
  return [...new Set(rows.map((r) => r.newOid))];
}

export async function getAttemptByOp(opId: string): Promise<CollabFinalAttempt | null> {
  const [row] = await db.select().from(collabFinalAttempts).where(eq(collabFinalAttempts.opId, opId)).limit(1);
  return row ?? null;
}

export async function executingAttempts(projectId?: string): Promise<CollabFinalAttempt[]> {
  const cond = projectId
    ? and(eq(collabFinalAttempts.state, "executing"), eq(collabFinalAttempts.projectId, projectId))
    : eq(collabFinalAttempts.state, "executing");
  return db.select().from(collabFinalAttempts).where(cond).orderBy(collabFinalAttempts.createdAt);
}
