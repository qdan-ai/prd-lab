import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "./db/client";
import { projectMembers, projects, userVisibleDepartments, users } from "./db/schema";

/**
 * Logged-in guest-content visibility (v4.1 Scheme A).
 * Bind to the outer `projects` table; never grants team-snapshot access.
 *
 * Rules:
 * - Outer project must be active (`archived_at IS NULL`) and viewer account must exist and be active.
 * - Creator (`owner_id = userId`) or active `repo`/`collab` collaborator (`project_members`) can always read.
 * - `visibility = 'team'` is readable by:
 *   1. site `admin`
 *   2. viewer with `team_view_scope = 'all'` (e.g. department director, decoupled from admin)
 *   3. viewer whose non-null `department_id` matches `projects.department_id`
 *   4. viewer with `team_view_scope = 'custom'` and `projects.department_id` in `user_visible_departments`
 * - Unassigned viewers (`department_id IS NULL`) never match unassigned projects unless admin or `team_view_scope = 'all'`.
 */
export function projectReadableBy(userId: string): SQL {
  return and(
    isNull(projects.archivedAt),
    sql`EXISTS (
      SELECT 1
      FROM ${users} AS _pa_viewer
      WHERE _pa_viewer.id = ${userId}
        AND _pa_viewer.archived_at IS NULL
        AND (
          ${projects.ownerId} = ${userId}
          OR (
            ${projects.kind} IN ('repo', 'collab')
            AND EXISTS (
              SELECT 1
              FROM ${projectMembers} AS _pa_pm
              WHERE _pa_pm.project_id = ${projects.id}
                AND _pa_pm.user_id = ${userId}
                AND _pa_pm.removed_at IS NULL
            )
          )
          OR (
            ${projects.visibility} = 'team'
            AND (
              _pa_viewer.role = 'admin'
              OR _pa_viewer.team_view_scope = 'all'
              OR (
                _pa_viewer.department_id IS NOT NULL
                AND _pa_viewer.department_id = ${projects.departmentId}
              )
              OR (
                _pa_viewer.team_view_scope = 'custom'
                AND ${projects.departmentId} IS NOT NULL
                AND EXISTS (
                  SELECT 1
                  FROM ${userVisibleDepartments} AS _pa_uvd
                  WHERE _pa_uvd.user_id = _pa_viewer.id
                    AND _pa_uvd.department_id = ${projects.departmentId}
                )
              )
            )
          )
        )
    )`,
  )!;
}

/** Rechecks current DB visibility/membership/department using an authenticated (or signed preview-token) user ID. */
export async function canReadProject(projectId: string, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), projectReadableBy(userId)))
    .limit(1);
  return rows.length > 0;
}
