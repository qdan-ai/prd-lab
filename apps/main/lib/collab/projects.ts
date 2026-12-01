import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  COLLAB_CONTRACT_VERSION,
  COLLAB_FIELD_LIMITS,
  collabRepos,
  collabVersions,
  db,
  GIT_HTTP_PREFIX,
  idempotencyKeys,
  isUuid,
  projectMembers,
  projects,
  users,
  versions,
  type CollabProject,
  type CollabRole,
} from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard";
import { isPgError, PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION } from "@/lib/api/pg-errors";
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

/** GET /projects：当前用户站内可读的协同项目（team 可见、或当前成员）。 */
export async function listProjects(session: Session, origin: string): Promise<CollabProject[]> {
  const memberOf = db
    .select({ projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(and(eq(projectMembers.userId, session.userId), isNull(projectMembers.removedAt)));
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
    .where(
      and(
        eq(projects.kind, "collab"),
        isNull(projects.archivedAt),
        or(eq(projects.visibility, "team"), inArray(projects.id, memberOf)),
      ),
    )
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

/**
 * POST /projects（设计 T6a）：
 *   1. SQL 事务：幂等记录（collab:create:<requestId>）→ projects(kind=collab) → project_members(lead) → 系统方案 → collab_repos(initializing)
 *   2. RPC gateway init（建库、写配置、写空初始提交；gateway 侧幂等）
 *   3. 成功 → ready；失败 → failed（项目显示「初始化失败，可重试」）
 * 同一 requestId 重放：返回同一项目；未 ready 时再试一次第 2 步。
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

  const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, session.userId)).limit(1);
  if (!user) throw new CollabError("unauthorized");
  if (user.passwordHash === null) {
    throw new CollabError("personal_password_required", "请先设置个人密码后再新建协同项目");
  }

  const replay = await findCreateReplay(requestId, session.userId);
  if (replay) return finishInit(replay, session, origin, 200);

  const projectId = randomUUID();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(idempotencyKeys).values({ key: idemKey(requestId), userId: session.userId, responseJson: { projectId } });
      await tx.insert(projects).values({ id: projectId, name, ownerId: session.userId, visibility, kind: "collab" });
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
  } catch (e) {
    if (isPgError(e, PG_UNIQUE_VIOLATION)) {
      // 并发重放同一 requestId：另一请求已建好
      const again = await findCreateReplay(requestId, session.userId);
      if (again) return finishInit(again, session, origin, 200);
      throw new CollabError("name_conflict", "project name already exists");
    }
    if (isPgError(e, PG_FOREIGN_KEY_VIOLATION)) throw new CollabError("unauthorized", "登入态失效，请重新登入");
    throw e;
  }
  return finishInit(projectId, session, origin, 201, requestId);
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
