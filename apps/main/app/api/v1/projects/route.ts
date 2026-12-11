import { AuthenticationUnavailableError } from "@/lib/auth/errors";
import { and, desc, eq, inArray, isNull, max, ne, or, sql as drizzleSql } from "drizzle-orm";
import { db, departments, isCollabEnabled, projectMembers, projectReadableBy, notTeamVersion, projects, snapshotInAudience, snapshots, versions, users } from "@prd-lab/core";
import { collabRequiresNewClient } from "@/lib/collab/legacy-guard";
import { getSession, type Session } from "@/lib/api/auth-guard";
import { canEditProject, canChangeProjectVisibility } from "@/lib/api/owner-check";
import { errorResponse } from "@/lib/api/errors";
import { extractSqlMessage, isPgError, PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION } from "@/lib/api/pg-errors";
import { insertReturning } from "@/lib/db/insert-returning";

export async function GET(request: Request) {
  let session;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return errorResponse("authentication_unavailable");
    throw e;
  }
  if (!session) return errorResponse("unauthorized");

  const url = new URL(request.url);
  // 协同项目只在功能开关打开时，返回给网页（浏览器会话）和显式带 include=collab 的新版客户端；
  // 老版本 CLI 用令牌请求，看到的列表与以前完全一致；开关关闭（含回退）时一律不返回（设计 D13）。
  const includeCollab = isCollabEnabled() && (!session.tokenId || url.searchParams.get("include") === "collab");
  if (url.searchParams.get("view") === "switcher") {
    return Response.json(await getSwitcherView(session, includeCollab));
  }
  return Response.json(await getProjectList(session.userId, includeCollab));
}

export async function POST(request: Request) {
  let session;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return errorResponse("authentication_unavailable");
    throw e;
  }
  if (!session) return errorResponse("unauthorized");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("validation_error", "invalid JSON");
  }
  const parsed = parseCreateBody(body);
  if (!parsed.ok) return errorResponse("validation_error", parsed.message);

  // 老版本 CLI 看不到协同项目：按协同项目名推送时会走到这里新建同名普通项目。
  // 令牌请求、且本人是同名协同项目的在册成员时拒绝并提示升级（设计 D13 兼容矩阵；验收 P-4）。
  if (session.tokenId && isCollabEnabled()) {
    const [sameName] = await db
      .select({ id: projects.id })
      .from(projects)
      .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
      .where(
        and(
          eq(projects.kind, "collab"),
          eq(projects.name, parsed.name),
          isNull(projects.archivedAt),
          eq(projectMembers.userId, session.userId),
          isNull(projectMembers.removedAt),
        ),
      )
      .limit(1);
    if (sameName) return collabRequiresNewClient();
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const [creator] = await db
      .select({ departmentId: users.departmentId, archivedAt: users.archivedAt })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);
    if (!creator || creator.archivedAt) {
      return errorResponse("unauthorized", "登入态失效，请重新登入");
    }

    try {
      // S17：项目与方案解耦——只建 project，不再自动建第一个 version。
      // v4.1 §3.7：事务首句按 departments → users DAG 前锁，并固化创建者当前 department_id。
      const project = await db.transaction(async (tx) => {
        if (creator.departmentId !== null) {
          const locked = await tx.execute(
            drizzleSql`SELECT id FROM ${departments} WHERE id = ${creator.departmentId} LIMIT 1 LOCK IN SHARE MODE`,
          );
          if (!firstRow(locked)) throw new RetryDepartmentPreLockError();
        } else {
          const locked = await tx.execute(
            drizzleSql`SELECT department_id, archived_at FROM ${users} WHERE id = ${session.userId} LIMIT 1 LOCK IN SHARE MODE`,
          );
          const row = firstRow(locked);
          if (!row || row.archived_at != null) throw new CreatorUnauthorizedError();
          if (row.department_id != null) throw new RetryDepartmentPreLockError();
        }

        return insertReturning(tx, projects, {
          name: parsed.name,
          ownerId: session.userId,
          visibility: parsed.visibility,
          departmentId: creator.departmentId,
        });
      });

      return Response.json({ project }, { status: 201 });
    } catch (e: unknown) {
      if (e instanceof CreatorUnauthorizedError) {
        return errorResponse("unauthorized", "登入态失效，请重新登入");
      }
      if (e instanceof RetryDepartmentPreLockError) {
        if (attempt === 0) continue;
        return errorResponse("authentication_unavailable", "部门状态正在变更，请稍后重试", { retryable: true });
      }
      if (isPgError(e, PG_UNIQUE_VIOLATION)) {
        return errorResponse("name_conflict", "project name already exists");
      }
      if (isPgError(e, PG_FOREIGN_KEY_VIOLATION)) {
        // 1452 反选：仅 projects_department_id 外键走重试 / 503，绝不误报 401；其余 users 外键维持 401
        if (extractSqlMessage(e).includes(PROJECTS_DEPT_FK_NAME)) {
          if (attempt === 0) continue;
          return errorResponse("authentication_unavailable", "部门状态正在变更，请稍后重试", { retryable: true });
        }
        return errorResponse("unauthorized", "登入态失效，请重新登入");
      }
      // dev 暴露 stack 便于排查；prod 走 throw 让 Next.js 默认 500 handler
      if (process.env.NODE_ENV !== "production") {
        console.error("[POST /projects] internal error", e);
        const err = e as { message?: string; stack?: string; code?: string };
        return Response.json(
          {
            error_code: "internal_error",
            message: err.message ?? "unknown",
            stack: err.stack?.split("\n").slice(0, 6).join("\n"),
            pgCode: err.code,
          },
          { status: 500 },
        );
      }
      throw e;
    }
  }
  return errorResponse("authentication_unavailable", "部门状态正在变更，请稍后重试", { retryable: true });
}

// ---- helpers ----

const PROJECTS_DEPT_FK_NAME = "projects_department_id_departments_id_fk";
class RetryDepartmentPreLockError extends Error {}
class CreatorUnauthorizedError extends Error {}

function firstRow(result: unknown): Record<string, unknown> | undefined {
  const rows = Array.isArray(result) ? result[0] : undefined;
  return Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined) : undefined;
}

function parseCreateBody(body: unknown):
  | { ok: true; name: string; visibility: "private" | "team" }
  | { ok: false; message: string } {
  if (typeof body !== "object" || body === null) {
    return { ok: false, message: "body must be JSON object" };
  }
  const b = body as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name || name.length > 128) return { ok: false, message: "invalid name" };

  const visibility = b.visibility === "team" ? "team" : "private";

  return { ok: true, name, visibility };
}

async function getProjectList(userId: string, includeCollab: boolean) {
  return db
    .select()
    .from(projects)
    .where(
      and(
        isNull(projects.archivedAt),
        projectReadableBy(userId),
        includeCollab ? undefined : ne(projects.kind, "collab"),
      ),
    )
    .orderBy(desc(projects.createdAt));
}

/**
 * docs/09 关键路由：GET /api/v1/projects?view=switcher
 * 返回 [{ id, name, visibility, ownedByMe, versions: [...] }]
 * S1 因无 snapshot，latest_snapshot / current_snapshot_seq / active_count 暂为 null/0
 */
async function getSwitcherView(session: Pick<Session, "userId">, includeCollab: boolean) {
  const userId = session.userId;
  const [viewerRows, visibleProjects] = await Promise.all([
    db
      .select({ role: users.role })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.archivedAt)))
      .limit(1),
    db
      .select({
        id: projects.id,
        name: projects.name,
        visibility: projects.visibility,
        ownerId: projects.ownerId,
        kind: projects.kind,
      })
      .from(projects)
      .where(
        and(
          isNull(projects.archivedAt),
          projectReadableBy(userId),
          includeCollab ? undefined : ne(projects.kind, "collab"),
        ),
      )
      .orderBy(projects.name),
  ]);

  if (visibleProjects.length === 0) return [];
  const freshSession = { userId, isAdmin: viewerRows[0]?.role === "admin" };

  const projectIds = visibleProjects.map((p) => p.id);
  const allVersions = await db
    .select({
      id: versions.id,
      projectId: versions.projectId,
      name: versions.name,
      seqNo: versions.seqNo,
      createdAt: versions.createdAt,
    })
    .from(versions)
    .where(
      and(isNull(versions.archivedAt), inArray(versions.projectId, projectIds), notTeamVersion(versions.id)),
    )
    .orderBy(versions.seqNo);

  const versionsByProject = new Map<string, typeof allVersions>();
  for (const v of allVersions) {
    const arr = versionsByProject.get(v.projectId) ?? [];
    arr.push(v);
    versionsByProject.set(v.projectId, arr);
  }

  // S8：snapshot 平行化，无 currentSnapshotSeq；改返 latestSnapshotSeq（最大活跃 seq）
  const versionIds = allVersions.map((v) => v.id);
  type SnapshotAgg = {
    activeCount: Map<string, number>;
    latestSeq: Map<string, number>;
    latest: Map<
      string,
      {
        seqNo: number;
        versionLabel: string | null;
        uploaderName: string;
        createdAt: Date;
        changeNote: string;
      }
    >;
  };
  const agg: SnapshotAgg = {
    activeCount: new Map(),
    latestSeq: new Map(),
    latest: new Map(),
  };
  if (versionIds.length > 0) {
    const counts = await db
      .select({
        versionId: snapshots.versionId,
        activeCount: drizzleSql<number>`COUNT(*)`,
        latestSeq: max(snapshots.seqNo),
      })
      .from(snapshots)
      .where(
        and(inArray(snapshots.versionId, versionIds), isNull(snapshots.archivedAt), snapshotInAudience("guest")),
      )
      .groupBy(snapshots.versionId);
    for (const c of counts) {
      agg.activeCount.set(c.versionId, c.activeCount);
      if (c.latestSeq != null) agg.latestSeq.set(c.versionId, c.latestSeq);
    }

    // latestSnapshot 元数据
    const latestPairs = counts.flatMap((c) =>
      c.latestSeq != null ? [{ versionId: c.versionId, seqNo: c.latestSeq }] : [],
    );
    if (latestPairs.length > 0) {
      const latestRows = await db
        .select({
          versionId: snapshots.versionId,
          seqNo: snapshots.seqNo,
          versionLabel: snapshots.versionLabel,
          createdAt: snapshots.createdAt,
          changeNote: snapshots.changeNote,
          uploaderName: users.name,
        })
        .from(snapshots)
        .innerJoin(users, eq(snapshots.uploaderId, users.id))
        .where(
          and(
            isNull(snapshots.archivedAt),
            snapshotInAudience("guest"),
            or(
              ...latestPairs.map((p) =>
                and(eq(snapshots.versionId, p.versionId), eq(snapshots.seqNo, p.seqNo)),
              ),
            ),
          ),
        );
      for (const r of latestRows) {
        agg.latest.set(r.versionId, {
          seqNo: r.seqNo,
          versionLabel: r.versionLabel,
          uploaderName: r.uploaderName,
          createdAt: r.createdAt,
          changeNote: r.changeNote,
        });
      }
    }
  }

  return visibleProjects.map((p) => ({
    id: p.id,
    name: p.name,
    visibility: p.visibility,
    kind: p.kind,
    ownedByMe: p.ownerId === userId,
    canManage: canEditProject(p, freshSession),
    canChangeVisibility: canChangeProjectVisibility(p, freshSession, p.visibility === "team" ? "private" : "team"),
    versions: (versionsByProject.get(p.id) ?? []).map((v) => ({
      id: v.id,
      name: v.name,
      seqNo: v.seqNo,
      activeCount: agg.activeCount.get(v.id) ?? 0,
      latestSnapshotSeq: agg.latestSeq.get(v.id) ?? null,
      latestSnapshot: agg.latest.get(v.id) ?? null,
    })),
  }));
}
