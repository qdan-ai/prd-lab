import { AuthenticationUnavailableError } from "@/lib/auth/errors";
import { projectReadableBy } from "@prd-lab/core";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db, notTeamVersion, projects, versions } from "@prd-lab/core";
import { getSession } from "@/lib/api/auth-guard";
import { canEditProject } from "@/lib/api/owner-check";
import { errorResponse } from "@/lib/api/errors";
import { isPgError, PG_UNIQUE_VIOLATION, PG_LOCK_NOT_AVAILABLE } from "@/lib/api/pg-errors";
import { insertReturning } from "@/lib/db/insert-returning";
import { collabRequiresNewClient } from "@/lib/collab/legacy-guard";

type Ctx = { params: Promise<{ pid: string }> };

export async function GET(_: Request, { params }: Ctx) {
  let session;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return errorResponse("authentication_unavailable");
    throw e;
  }
  if (!session) return errorResponse("unauthorized");
  const { pid } = await params;

  // 可见性过滤
  const projRows = await db
    .select({ visibility: projects.visibility, ownerId: projects.ownerId, kind: projects.kind })
    .from(projects)
    .where(and(eq(projects.id, pid), projectReadableBy(session.userId)))
    .limit(1);
  if (!projRows[0]) return errorResponse("not_found");
  if (projRows[0].kind === "collab") return collabRequiresNewClient();

  const list = await db
    .select()
    .from(versions)
    .where(and(eq(versions.projectId, pid), isNull(versions.archivedAt), notTeamVersion(versions.id)))
    .orderBy(asc(versions.seqNo));
  return Response.json(list);
}

export async function POST(request: Request, { params }: Ctx) {
  let session;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return errorResponse("authentication_unavailable");
    throw e;
  }
  if (!session) return errorResponse("unauthorized");
  const { pid } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("validation_error", "invalid JSON");
  }
  const parsed = parseCreateBody(body);
  if (!parsed.ok) return errorResponse("validation_error", parsed.message);

  // 仅创建者可建 version
  const projRows = await db
    .select({ ownerId: projects.ownerId, visibility: projects.visibility, kind: projects.kind })
    .from(projects)
    .where(and(eq(projects.id, pid), isNull(projects.archivedAt)))
    .limit(1);
  if (!projRows[0]) return errorResponse("not_found");
  if (projRows[0].kind === "collab") return collabRequiresNewClient();
  if (!canEditProject(projRows[0], session)) return errorResponse("not_owner");
  // 仓库项目只有一个系统方案，由仓库式推送维护
  if (projRows[0].kind === "repo") {
    return errorResponse("repo_managed", "该项目由 G-canvas 仓库式推送维护，不能新建方案");
  }

  try {
    const result = await db.transaction(async (tx) => {
      // FOR UPDATE 锁 projects 行，防止并发抢 seq_no
      // （即便不直接改 projects 也锁住，作为该项目所有 versions 写入的串行点）
      await tx.execute(
        sql`SELECT 1 FROM projects WHERE id = ${pid} FOR UPDATE`,
      );

      // 拿当前最大 seq_no（含归档）
      const maxRow = await tx
        .select({ maxSeq: sql<number | null>`MAX(${versions.seqNo})` })
        .from(versions)
        .where(eq(versions.projectId, pid));
      const nextSeq = (maxRow[0]?.maxSeq ?? 0) + 1;

      const version = await insertReturning(tx, versions, {
        projectId: pid,
        name: parsed.name,
        seqNo: nextSeq,
        createdBy: session.userId,
      });
      return version;
    });
    return Response.json(result, { status: 201 });
  } catch (e: unknown) {
    if (isPgError(e, PG_UNIQUE_VIOLATION)) {
      return errorResponse("name_conflict", "version name already exists");
    }
    if (isPgError(e, PG_LOCK_NOT_AVAILABLE)) {
      return errorResponse("version_locked");
    }
    throw e;
  }
}

// ---- helpers ----

function parseCreateBody(body: unknown):
  | { ok: true; name: string }
  | { ok: false; message: string } {
  if (typeof body !== "object" || body === null) {
    return { ok: false, message: "body must be JSON object" };
  }
  const b = body as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name || name.length > 64) return { ok: false, message: "invalid name" };
  return { ok: true, name };
}

