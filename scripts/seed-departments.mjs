#!/usr/bin/env node
/**
 * 部门初始化与存量成员批量归位脚本（幂等、默认 --dry-run、单事务 --apply）。
 *
 * 用法：
 *   node scripts/seed-departments.mjs [--dry-run | --apply] [--users path/to/mapping.{json|csv}]
 *
 * 说明：
 *   1. 13 个初始部门清单与 packages/core/src/departments.ts 及 0012_user_departments.sql 保持完全一致。
 *   2. 仅传 --dry-run（默认）时只读校验并打印差异报告，不写入任何数据。
 *   3. 传 --apply 时在单个事务内幂等补齐初始部门，并按核验通过的 --users 清单归位存量用户与未归属历史项目。
 *   4. 若用户映射存在未匹配账号、重名歧义、未知部门名或非法 scope，脚本直接报错退出且不做任何写入。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const INITIAL_DEPARTMENTS = [
  { id: "11000000-0000-4000-8000-000000000001", name: "开发一部" },
  { id: "11000000-0000-4000-8000-000000000002", name: "开发二部" },
  { id: "11000000-0000-4000-8000-000000000003", name: "开发三部" },
  { id: "11000000-0000-4000-8000-000000000004", name: "开发四部" },
  { id: "11000000-0000-4000-8000-000000000005", name: "开发五部" },
  { id: "11000000-0000-4000-8000-000000000006", name: "开发六部" },
  { id: "11000000-0000-4000-8000-000000000007", name: "开发七部" },
  { id: "11000000-0000-4000-8000-000000000008", name: "开发八部" },
  { id: "11000000-0000-4000-8000-000000000010", name: "开发十部" },
  { id: "11000000-0000-4000-8000-000000000011", name: "综合产品部" },
  { id: "11000000-0000-4000-8000-000000000012", name: "科技运营部" },
  { id: "11000000-0000-4000-8000-000000000013", name: "数据运营管理部" },
  { id: "11000000-0000-4000-8000-000000000014", name: "科技研发部" },
];

const VALID_SCOPES = new Set(["own_dept", "custom", "all"]);

function loadDotEnv() {
  if (process.env.DATABASE_URL) return;
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

function parseArgs(argv) {
  let apply = false;
  let dryRun = false;
  let usersFile = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--users") {
      usersFile = argv[++i];
      if (!usersFile) throw new Error("--users requires a file path");
    } else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node scripts/seed-departments.mjs [--dry-run | --apply] [--users mapping.json|mapping.csv]

Options:
  --dry-run        Validate and print planned changes without writing (default)
  --apply          Execute idempotent seeding and user onboarding in a single transaction
  --users <file>   Optional JSON or CSV mapping file for existing user onboarding
                   JSON item: { name?, email?, identifier?, department?: string|null, teamViewScope?: "own_dept"|"custom"|"all", visibleDepartments?: string[], migrateUnassignedProjects?: boolean }
                   CSV cols : identifier|name|email, department, team_view_scope, visible_departments (separated by ; or |), migrate_unassigned_projects
`);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (apply && dryRun) throw new Error("Cannot combine --apply and --dry-run");
  return { apply, usersFile };
}

function parseCsvLine(line) {
  const fields = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function parseBool(v, defaultVal) {
  if (v === undefined || v === null || v === "") return defaultVal;
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  if (["true", "1", "yes", "y"].includes(s)) return true;
  if (["false", "0", "no", "n"].includes(s)) return false;
  throw new Error(`Invalid boolean value: ${v}`);
}

function loadUserEntries(filePath) {
  const abs = path.resolve(process.cwd(), filePath);
  const raw = fs.readFileSync(abs, "utf8").replace(/^\uFEFF/, "");
  if (abs.toLowerCase().endsWith(".json")) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("JSON users file must be an array");
    return parsed.map((item, idx) => ({
      rowLabel: `row #${idx + 1}`,
      identifier: item.identifier ? String(item.identifier).trim() : "",
      name: item.name ? String(item.name).trim() : "",
      email: item.email ? String(item.email).trim().toLowerCase() : "",
      hasDepartment: Object.prototype.hasOwnProperty.call(item, "department"),
      department: item.department === null || item.department === "" || item.department === "未归属"
        ? null
        : (item.department !== undefined ? String(item.department).trim() : undefined),
      teamViewScope: item.teamViewScope !== undefined && item.teamViewScope !== "" ? String(item.teamViewScope).trim() : undefined,
      visibleDepartments: Array.isArray(item.visibleDepartments)
        ? item.visibleDepartments.map((d) => String(d).trim()).filter(Boolean)
        : undefined,
      migrateUnassignedProjects: item.migrateUnassignedProjects === undefined
        ? undefined
        : parseBool(item.migrateUnassignedProjects, true),
    }));
  }

  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  return lines.slice(1).map((line, idx) => {
    const vals = parseCsvLine(line);
    const get = (k) => {
      const i = headers.indexOf(k);
      return i === -1 ? undefined : vals[i];
    };
    const deptRaw = get("department");
    const visRaw = get("visible_departments");
    const migRaw = get("migrate_unassigned_projects");
    const scopeRaw = get("team_view_scope");
    return {
      rowLabel: `CSV line ${idx + 2}`,
      identifier: (get("identifier") ?? "").trim(),
      name: (get("name") ?? "").trim(),
      email: (get("email") ?? "").trim().toLowerCase(),
      hasDepartment: deptRaw !== undefined && deptRaw !== "",
      department: deptRaw === undefined || deptRaw === "" ? undefined : (deptRaw === "未归属" || deptRaw === "NULL" ? null : deptRaw.trim()),
      teamViewScope: scopeRaw ? scopeRaw.trim() : undefined,
      visibleDepartments: visRaw
        ? visRaw.split(/[;|]/).map((s) => s.trim()).filter(Boolean)
        : undefined,
      migrateUnassignedProjects: migRaw !== undefined && migRaw !== "" ? parseBool(migRaw, true) : undefined,
    };
  });
}

function resolveMysql2() {
  const corePkgJson = path.join(repoRoot, "packages/core/package.json");
  const req = createRequire(corePkgJson);
  return req("mysql2/promise");
}

async function main() {
  loadDotEnv();
  const { apply, usersFile } = parseArgs(process.argv.slice(2));
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL is not set");

  const mysql = resolveMysql2();
  const safeDbLabel = dbUrl.replace(/:[^:@/]+@/, ":***@");
  console.log(`[seed-departments] Mode: ${apply ? "APPLY" : "DRY-RUN"} | Target: ${safeDbLabel}`);

  const conn = await mysql.createConnection(dbUrl);
  try {
    const [existingDepts] = await conn.query("SELECT id, name FROM departments");
    const deptByName = new Map(existingDepts.map((d) => [d.name, d.id]));
    const deptById = new Map(existingDepts.map((d) => [d.id, d.name]));

    const missingDepts = [];
    for (const d of INITIAL_DEPARTMENTS) {
      if (!deptByName.has(d.name) && !deptById.has(d.id)) {
        missingDepts.push(d);
        deptByName.set(d.name, d.id);
        deptById.set(d.id, d.name);
      }
    }

    console.log(`[seed-departments] Initial 13 departments: ${INITIAL_DEPARTMENTS.length - missingDepts.length} already present, ${missingDepts.length} to insert.`);
    if (missingDepts.length > 0) {
      console.log("  Will insert:", missingDepts.map((d) => d.name).join(", "));
    }

    const userPlans = [];
    const errors = [];

    if (usersFile) {
      const entries = loadUserEntries(usersFile);
      const [activeUsers] = await conn.query(
        "SELECT id, name, email, role, department_id AS departmentId, team_view_scope AS teamViewScope FROM users WHERE archived_at IS NULL",
      );
      const [unassignedCounts] = await conn.query(
        "SELECT owner_id AS ownerId, COUNT(*) AS cnt FROM projects WHERE archived_at IS NULL AND department_id IS NULL GROUP BY owner_id",
      );
      const unassignedMap = new Map(unassignedCounts.map((r) => [r.ownerId, Number(r.cnt)]));

      const seenUserIds = new Set();

      for (const entry of entries) {
        let matches = [];
        if (entry.email) {
          matches = activeUsers.filter((u) => (u.email ?? "").toLowerCase() === entry.email);
        } else if (entry.name) {
          matches = activeUsers.filter((u) => u.name === entry.name);
        } else if (entry.identifier) {
          const idLower = entry.identifier.toLowerCase();
          matches = activeUsers.filter(
            (u) => u.name === entry.identifier || (u.email ?? "").toLowerCase() === idLower,
          );
        } else {
          errors.push(`${entry.rowLabel}: missing identifier/name/email`);
          continue;
        }

        if (matches.length === 0) {
          errors.push(`${entry.rowLabel}: no active user matched (${entry.email || entry.name || entry.identifier})`);
          continue;
        }
        if (matches.length > 1) {
          errors.push(`${entry.rowLabel}: ambiguous match (${matches.length} users for ${entry.identifier || entry.name})`);
          continue;
        }

        const user = matches[0];
        if (seenUserIds.has(user.id)) {
          errors.push(`${entry.rowLabel}: duplicate entry for user "${user.name}" (${user.id})`);
          continue;
        }
        seenUserIds.add(user.id);

        let targetDeptId = user.departmentId;
        if (entry.hasDepartment) {
          if (entry.department === null) {
            targetDeptId = null;
          } else {
            const resolved = deptByName.get(entry.department);
            if (!resolved) {
              errors.push(`${entry.rowLabel} (${user.name}): unknown department "${entry.department}"`);
              continue;
            }
            targetDeptId = resolved;
          }
        }

        let targetScope = user.teamViewScope;
        let extraDeptIds = null;
        if (entry.visibleDepartments && entry.visibleDepartments.length > 0 && entry.teamViewScope !== "custom") {
          errors.push(
            `${entry.rowLabel} (${user.name}): visibleDepartments provided without teamViewScope="custom" (explicitly set teamViewScope="custom" to avoid silent drop)`,
          );
          continue;
        }
        if (entry.teamViewScope !== undefined) {
          if (!VALID_SCOPES.has(entry.teamViewScope)) {
            errors.push(`${entry.rowLabel} (${user.name}): invalid teamViewScope "${entry.teamViewScope}"`);
            continue;
          }
          if (user.role === "admin" && entry.teamViewScope !== "own_dept") {
            errors.push(`${entry.rowLabel} (${user.name}): admin user has fixed all-department visibility; omit teamViewScope or keep own_dept`);
            continue;
          }
          targetScope = entry.teamViewScope;
          if (targetScope === "custom") {
            const rawExtra = entry.visibleDepartments ?? [];
            const resolvedExtra = [];
            let badExtra = false;
            for (const dn of rawExtra) {
              const did = deptByName.get(dn);
              if (!did) {
                errors.push(`${entry.rowLabel} (${user.name}): unknown visibleDepartment "${dn}"`);
                badExtra = true;
              } else if (did !== targetDeptId && !resolvedExtra.includes(did)) {
                resolvedExtra.push(did);
              }
            }
            if (badExtra) continue;
            if (resolvedExtra.length === 0) {
              errors.push(`${entry.rowLabel} (${user.name}): custom scope requires at least 1 extra department besides user's own department`);
              continue;
            }
            extraDeptIds = resolvedExtra;
          } else {
            extraDeptIds = [];
          }
        }

        const canMigrate = user.departmentId === null && targetDeptId !== null;
        const shouldMigrate = canMigrate && (entry.migrateUnassignedProjects ?? true);
        if (entry.migrateUnassignedProjects === true && !canMigrate) {
          errors.push(`${entry.rowLabel} (${user.name}): migrateUnassignedProjects=true is only allowed for first-time assignment (user already has department or target is null)`);
          continue;
        }

        userPlans.push({
          user,
          targetDeptId,
          targetDeptName: targetDeptId ? deptById.get(targetDeptId) : "未归属",
          deptChanged: targetDeptId !== user.departmentId,
          targetScope,
          scopeChanged: entry.teamViewScope !== undefined,
          extraDeptIds,
          shouldMigrate,
          migrateCount: shouldMigrate ? (unassignedMap.get(user.id) ?? 0) : 0,
        });
      }

      console.log(`[seed-departments] User onboarding entries: ${entries.length} parsed, ${userPlans.length} valid, ${errors.length} errors.`);
      for (const p of userPlans) {
        const parts = [];
        if (p.deptChanged) parts.push(`dept -> ${p.targetDeptName}`);
        if (p.scopeChanged) parts.push(`scope -> ${p.targetScope}${p.extraDeptIds?.length ? ` (+${p.extraDeptIds.length})` : ""}`);
        if (p.shouldMigrate) parts.push(`migrate ${p.migrateCount} unassigned active projects`);
        console.log(`  - ${p.user.name} (${p.user.role}): ${parts.length ? parts.join("; ") : "no-op"}`);
      }
    }

    if (errors.length > 0) {
      console.error("\n[seed-departments] Validation FAILED (0 changes written):");
      for (const err of errors) console.error(`  ✗ ${err}`);
      process.exitCode = 1;
      return;
    }

    if (!apply) {
      console.log("\n[seed-departments] DRY-RUN complete. Re-run with --apply to commit these changes.");
      return;
    }

    await conn.beginTransaction();
    try {
      for (const d of INITIAL_DEPARTMENTS) {
        await conn.execute("INSERT IGNORE INTO `departments` (`id`, `name`) VALUES (?, ?)", [d.id, d.name]);
      }

      // 严守全局锁序 DAG：departments (PK 升序逐行 FOR UPDATE) -> users (PK 升序逐行 FOR UPDATE) -> uvd / projects
      const deptIdsToLock = [...new Set(
        userPlans.flatMap((p) => [
          ...(p.targetDeptId ? [p.targetDeptId] : []),
          ...(p.extraDeptIds ?? []),
        ]),
      )].sort();
      for (const did of deptIdsToLock) {
        const [dRows] = await conn.execute("SELECT `id` FROM `departments` WHERE `id` = ? LIMIT 1 FOR UPDATE", [did]);
        if (dRows.length === 0) {
          throw new Error(`Department ${did} was deleted concurrently during apply`);
        }
      }

      const lockedUsers = new Map();
      const userIdsToLock = [...new Set(userPlans.map((p) => p.user.id))].sort();
      for (const uid of userIdsToLock) {
        const [uRows] = await conn.execute(
          "SELECT `id`, `name`, `role`, `department_id` AS departmentId, `team_view_scope` AS teamViewScope, `archived_at` AS archivedAt FROM `users` WHERE `id` = ? LIMIT 1 FOR UPDATE",
          [uid],
        );
        if (uRows.length === 0 || uRows[0].archivedAt !== null) {
          throw new Error(`User ${uid} is missing or archived concurrently during apply`);
        }
        lockedUsers.set(uid, uRows[0]);
      }

      let totalMigrated = 0;
      for (const p of userPlans) {
        const current = lockedUsers.get(p.user.id);
        if (p.shouldMigrate && current.departmentId !== null) {
          throw new Error(
            `User "${current.name}" (${current.id}) was already assigned a department concurrently; aborting to preserve P3 non-transfer invariant`,
          );
        }
        const effectiveDeptId = p.deptChanged ? p.targetDeptId : current.departmentId;

        if (p.deptChanged && effectiveDeptId !== current.departmentId) {
          await conn.execute("UPDATE `users` SET `department_id` = ? WHERE `id` = ?", [effectiveDeptId, current.id]);
        }
        if (p.shouldMigrate && effectiveDeptId !== null) {
          const [res] = await conn.execute(
            "UPDATE `projects` SET `department_id` = ? WHERE `owner_id` = ? AND `department_id` IS NULL AND `archived_at` IS NULL",
            [effectiveDeptId, current.id],
          );
          totalMigrated += Number(res.affectedRows ?? 0);
        }

        // 基于加锁后的当前行计算目标 uvd 集合，并按完整复合 PK 精确差量删增（零空表 Gap Lock）
        const [existingUvdRows] = await conn.execute(
          "SELECT `department_id` AS departmentId FROM `user_visible_departments` WHERE `user_id` = ? FOR UPDATE",
          [current.id],
        );
        const existingUvdSet = new Set(existingUvdRows.map((r) => r.departmentId));

        if (p.scopeChanged) {
          if (current.role === "admin" && p.targetScope !== "own_dept") {
            throw new Error(`User "${current.name}" became admin concurrently; cannot change admin team_view_scope`);
          }
          const desiredSet = new Set(
            p.targetScope === "custom"
              ? (p.extraDeptIds ?? []).filter((did) => did !== effectiveDeptId)
              : [],
          );
          if (p.targetScope === "custom" && desiredSet.size === 0) {
            throw new Error(`User "${current.name}" has no extra departments left for custom scope`);
          }
          await conn.execute("UPDATE `users` SET `team_view_scope` = ? WHERE `id` = ?", [p.targetScope, current.id]);
          for (const did of [...existingUvdSet].sort()) {
            if (!desiredSet.has(did)) {
              await conn.execute(
                "DELETE FROM `user_visible_departments` WHERE `user_id` = ? AND `department_id` = ?",
                [current.id, did],
              );
            }
          }
          for (const did of [...desiredSet].sort()) {
            if (!existingUvdSet.has(did)) {
              await conn.execute(
                "INSERT INTO `user_visible_departments` (`user_id`, `department_id`) VALUES (?, ?)",
                [current.id, did],
              );
            }
          }
        } else if (effectiveDeptId !== null && existingUvdSet.has(effectiveDeptId)) {
          await conn.execute(
            "DELETE FROM `user_visible_departments` WHERE `user_id` = ? AND `department_id` = ?",
            [current.id, effectiveDeptId],
          );
          const remaining = [...existingUvdSet].filter((did) => did !== effectiveDeptId);
          if (current.teamViewScope === "custom" && remaining.length === 0) {
            await conn.execute("UPDATE `users` SET `team_view_scope` = 'own_dept' WHERE `id` = ?", [current.id]);
          }
        }
      }

      await conn.commit();
      console.log(`\n[seed-departments] APPLY succeeded: 13 initial departments ensured, ${userPlans.length} user records processed, ${totalMigrated} unassigned active projects migrated.`);
    } catch (err) {
      await conn.rollback();
      throw err;
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("[seed-departments] Error:", err.message || err);
  process.exit(1);
});
