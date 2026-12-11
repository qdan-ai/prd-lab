import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  COLLAB_CONTRACT_VERSION,
  COLLAB_FIELD_LIMITS,
  collabRepos,
  collabVersions,
  db,
  departments,
  GIT_HTTP_PREFIX,
  idempotencyKeys,
  isUuid,
  projectMembers,
  projectReadableBy,
  projects,
  users,
  versions,
  type CollabProject,
  type CollabRole,
} from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard";
import { extractSqlMessage, isPgError, PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION } from "@/lib/api/pg-errors";
import { gateway, GatewayRpcError } from "./gateway-client";
import { CollabError, loadReadableProject, officialOf, readJsonBody, type ProjectAccess } from "./service";

/** 系统方案名：界面不显示，只用来挂项目级分享（设计 D9）。 */
export const COLLAB_SYSTEM_VERSION_NAME = "协同项目";

export function gitUrlOf(origin: string, projectId: string): string {
  return `${origin}${GIT_HTTP_PREFIX}/${projectId}.git`;
}

function toApiProject(
  p: { id: string; name: string; visibility: "private" | "team"; ownerId: string; createdAt: Date | string },
  extra: {
    myRole: CollabRole | null;
    repoStatus: "initializing" | "ready" | "failed" | null;
    official: CollabProject["official"];
    systemVersionId: string;
    origin: string;
  },
): CollabProject {
  return {
    id: p.id,
    name: p.name,
    visibility: p.visibility,
    ownerId: p.ownerId,
    myRole: extra.myRole,
    repoStatus: extra.repoStatus ?? "initializing",
    official: extra.official,
    gitUrl: extra.myRole ? gitUrlOf(extra.origin, p.id) : null,
    systemVersionId: extra.systemVersionId,
    createdAt: new Date(p.createdAt).toISOString(),
  };
}

export async function projectView(access: ProjectAccess, origin: string): Promise<CollabProject> {
  const [row] = await db.select().from(projects).where(eq(projects.id, access.project.id)).limit(1);
  const official = (await officialOf([access.project.id])).get(access.project.id) ?? null;
  return toApiProject(row!, {
    myRole: access.membership.status === "member" ? access.membership.role : null,
    repoStatus: access.project.repoStatus,
    official,
    systemVersionId: access.systemVersionId,
    origin,
  });
}

/** GET /projects：当前用户站内可读的协同项目（与主站 projectReadableBy 同一口径）。 */
export async function listProjects(session: Session, origin: string): Promise<CollabProject[]> {
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      visibility: projects.visibility,
      ownerId: projects.ownerId,
      createdAt: projects.createdAt,
      repoStatus: collabRepos.status,
    })
    .from(projects)
    .leftJoin(collabRepos, eq(collabRepos.projectId, projects.id))
    .where(and(eq(projects.kind, "collab"), projectReadableBy(session.userId)))
    .orderBy(sql`${projects.createdAt} DESC`);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [roles, sysVersions, official] = await Promise.all([
    db
      .select({ projectId: projectMembers.projectId, role: projectMembers.role })
      .from(projectMembers)
      .where(and(inArray(projectMembers.projectId, ids), eq(projectMembers.userId, session.userId), isNull(projectMembers.removedAt))),
    db
      .select({ projectId: versions.projectId, id: versions.id, seqNo: versions.seqNo })
      .from(versions)
      .where(and(inArray(versions.projectId, ids), isNull(versions.archivedAt))),
    officialOf(ids),
  ]);
  const roleOf = new Map(roles.map((r) => [r.projectId, r.role]));
  const sysOf = new Map<string, { id: string; seqNo: number }>();
  for (const v of sysVersions) {
    const cur = sysOf.get(v.projectId);
    if (!cur || v.seqNo < cur.seqNo) sysOf.set(v.projectId, v);
  }
  return rows
    .filter((r) => sysOf.has(r.id))
    .map((r) =>
      toApiProject(r, {
        myRole: roleOf.get(r.id) ?? null,
        repoStatus: r.repoStatus,
        official: official.get(r.id) ?? null,
        systemVersionId: sysOf.get(r.id)!.id,
        origin,
      }),
    );
}

const idemKey = (requestId: string) => `collab:create:${requestId}`;
const PROJECTS_DEPT_FK_NAME = "projects_department_id_departments_id_fk";
class RetryDepartmentPreLockError extends Error {}
class CreatorUnauthorizedError extends Error {}

function firstRow(result: unknown): Record<string, unknown> | undefined {
  const rows = Array.isArray(result) ? result[0] : undefined;
  return Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined) : undefined;
}

/**
 * POST /projects（设计 T6a + v4.1 §3.7）：
 *   1. 事务前校验创建者未归档且已设个人密码，读取当前 department_id
 *   2. SQL 事务：前锁（departments / users LOCK IN SHARE MODE，严守 departments → users DAG）
 *      → 幂等记录（collab:create:<requestId>）→ projects(kind=collab, department_id) → project_members(lead) → 系统方案 → collab_repos(initializing)
 *   3. RPC gateway init（建库、写配置、写空初始提交；gateway 侧幂等）
 *   4. 成功 → ready；失败 → failed（项目显示「初始化失败，可重试」）
 * 同一 requestId 重放：返回同一项目；未 ready 时再试一次第 3 步。
 */
export async function createProject(session: Session, request: Request, origin: string): Promise<Response> {
  const body = await readJsonBody(request);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > COLLAB_FIELD_LIMITS.projectName) throw new CollabError("validation_error", "invalid name");
  if (body.visibility !== "team" && body.visibility !== "private") {
    throw new CollabError("validation_error", "visibility must be team or private");
  }
  const visibility = body.visibility;
  const requestId = body.requestId;
  if (typeof requestId !== "string" || !/^[A-Za-z0-9_.:-]{1,64}$/.test(requestId)) {
    throw new CollabError("validation_error", "requestId required (1..64 chars of A-Z a-z 0-9 _ . : -)");
  }

  const [initialUser] = await db
    .select({ departmentId: users.departmentId, archivedAt: users.archivedAt, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, session.userId))
    .limit(1);
  if (!initialUser || initialUser.archivedAt) throw new CollabError("unauthorized");
  if (initialUser.passwordHash === null) {
    throw new CollabError("personal_password_required", "请先设置个人密码后再新建协同项目");
  }

  const replay = await findCreateReplay(requestId, session.userId);
  if (replay) return finishInit(replay, session, origin, 200);

  const projectId = randomUUID();
  let creator = initialUser;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      const [freshUser] = await db
        .select({ departmentId: users.departmentId, archivedAt: users.archivedAt, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, session.userId))
        .limit(1);
      if (!freshUser || freshUser.archivedAt) throw new CollabError("unauthorized");
      if (freshUser.passwordHash === null) {
        throw new CollabError("personal_password_required", "请先设置个人密码后再新建协同项目");
      }
      creator = freshUser;
    }

    try {
      await db.transaction(async (tx) => {
        // 事务首句（必须在包含 idempotency_keys 在内的任何 INSERT 之前）：
        if (creator.departmentId !== null) {
          const locked = await tx.execute(
            sql`SELECT id FROM ${departments} WHERE id = ${creator.departmentId} LIMIT 1 LOCK IN SHARE MODE`,
          );
          if (!firstRow(locked)) throw new RetryDepartmentPreLockError();
        } else {
          const locked = await tx.execute(
            sql`SELECT department_id, archived_at FROM ${users} WHERE id = ${session.userId} LIMIT 1 LOCK IN SHARE MODE`,
          );
          const row = firstRow(locked);
          if (!row || row.archived_at != null) throw new CreatorUnauthorizedError();
          if (row.department_id != null) throw new RetryDepartmentPreLockError();
        }

        await tx.insert(idempotencyKeys).values({ key: idemKey(requestId), userId: session.userId, responseJson: { projectId } });
        await tx.insert(projects).values({
          id: projectId,
          name,
          ownerId: session.userId,
          visibility,
          kind: "collab",
          departmentId: creator.departmentId,
        });
        await tx.insert(projectMembers).values({ id: randomUUID(), projectId, userId: session.userId, role: "lead", addedBy: session.userId });
        await tx.insert(versions).values({
          id: randomUUID(),
          projectId,
          name: COLLAB_SYSTEM_VERSION_NAME,
          seqNo: 1,
          createdBy: session.userId,
        });
        await tx.insert(collabRepos).values({ projectId, status: "initializing" });
      });
      return finishInit(projectId, session, origin, 201, requestId);
    } catch (e) {
      if (e instanceof CreatorUnauthorizedError) {
        throw new CollabError("unauthorized", "登入态失效，请重新登入");
      }
      if (e instanceof RetryDepartmentPreLockError) {
        if (attempt === 0) continue;
        throw new CollabError("authentication_unavailable", "部门状态正在变更，请稍后重试", { retryable: true });
      }
      if (isPgError(e, PG_UNIQUE_VIOLATION)) {
        // 并发重放同一 requestId：另一请求已建好
        const again = await findCreateReplay(requestId, session.userId);
        if (again) return finishInit(again, session, origin, 200);
        throw new CollabError("name_conflict", "project name already exists");
      }
      if (isPgError(e, PG_FOREIGN_KEY_VIOLATION)) {
        // 1452 反选：projects_department_id 并发冲突绝不误报 401（防止 PM Studio 清空有效令牌）
        if (extractSqlMessage(e).includes(PROJECTS_DEPT_FK_NAME)) {
          if (attempt === 0) continue;
          throw new CollabError("authentication_unavailable", "部门状态正在变更，请稍后重试", { retryable: true });
        }
        throw new CollabError("unauthorized", "登入态失效，请重新登入");
      }
      throw e;
    }
  }
  throw new CollabError("authentication_unavailable", "部门状态正在变更，请稍后重试", { retryable: true });
}

async function findCreateReplay(requestId: string, userId: string): Promise<string | null> {
  const rows = await db
    .select({ userId: idempotencyKeys.userId, responseJson: idempotencyKeys.responseJson })
    .from(idempotencyKeys)
    .where(eq(idempotencyKeys.key, idemKey(requestId)));
  if (rows.length === 0) return null;
  const mine = rows.find((r) => r.userId === userId);
  if (!mine) throw new CollabError("idempotency_conflict", "requestId 已被其他用户使用");
  const pid = (mine.responseJson as { projectId?: unknown } | null)?.projectId;
  if (typeof pid !== "string") throw new CollabError("idempotency_conflict");
  return pid;
}

async function finishInit(projectId: string, session: Session, origin: string, status: number, requestId?: string): Promise<Response> {
  const access = await loadReadableProject(projectId, session.userId);
  if (access.project.repoStatus !== "ready" && (await isInitStage(projectId))) await runInit(projectId, requestId ?? randomUUID());
  const fresh = await loadReadableProject(projectId, session.userId);
  return Response.json({ contractVersion: COLLAB_CONTRACT_VERSION, project: await projectView(fresh, origin) }, { status });
}

/**
 * 只有「还没有任何版本」的项目才算初始化阶段，才允许（重新）初始化。
 * 已有版本的项目处于 failed，说明是 gateway 恢复无法判定而冻结的（设计 T6c 恢复表最后一行），
 * 必须人工处理，不能被「重试初始化」解冻。
 */
async function isInitStage(projectId: string): Promise<boolean> {
  const rows = await db.select({ id: collabVersions.id }).from(collabVersions).where(eq(collabVersions.projectId, projectId)).limit(1);
  return rows.length === 0;
}

/** 第 2、3 步：gateway 建库幂等，失败（含超时）标 failed，可再次重试。 */
export async function runInit(projectId: string, requestId: string): Promise<void> {
  try {
    await gateway.init(projectId, { requestId });
    await db.update(collabRepos).set({ status: "ready" }).where(eq(collabRepos.projectId, projectId));
  } catch (e) {
    if (!(e instanceof GatewayRpcError)) throw e;
    await db
      .update(collabRepos)
      .set({ status: "failed" })
      .where(and(eq(collabRepos.projectId, projectId), sql`${collabRepos.status} <> 'ready'`));
  }
}

/** POST /projects/:pid/init：初始化失败后由创建者重试（设计 T6a「可重试或删除」）。 */
export async function retryInit(session: Session, pid: string, origin: string): Promise<Response> {
  if (!isUuid(pid)) throw new CollabError("not_found");
  const access = await loadReadableProject(pid, session.userId);
  if (access.project.ownerId !== session.userId) throw new CollabError("forbidden_role", "只有项目创建者可以重试初始化");
  if (access.project.repoStatus !== "ready") {
    if (!(await isInitStage(pid))) {
      throw new CollabError("repo_not_ready", "项目已暂停写入，等待管理员人工处理，不能重试初始化", { repoStatus: access.project.repoStatus });
    }
    await runInit(pid, randomUUID());
  }
  const fresh = await loadReadableProject(pid, session.userId);
  return Response.json({ contractVersion: COLLAB_CONTRACT_VERSION, project: await projectView(fresh, origin) });
}
