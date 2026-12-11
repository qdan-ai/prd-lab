import { departments } from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard";
import type { DepartmentItem } from "@/lib/api-client";
import { AccountError } from "./account-errors";
import { accountTransaction, lockAccountUsers, requireLockedAccountSession } from "./account-session";

const zhCollator = new Intl.Collator("zh-Hans-CN");

/**
 * Stage 1 公共契约桩：供 Agent D 并行开发 `/admin/users` SSR 页面时获得真实类型与最小读能力；
 * 完整实现（聚合统计、并发锁序、增删改部门、设置用户部门与可见范围）由 Agent A 在本文件补全。
 */
export async function listDepartments(session: Session): Promise<DepartmentItem[]> {
  return accountTransaction(async (tx) => {
    const rows = await lockAccountUsers(tx, [session.userId]);
    const actor = await requireLockedAccountSession(tx, session, rows.get(session.userId));
    if (actor.role !== "admin") throw new AccountError("not_admin");
    const list = await tx.select({ id: departments.id, name: departments.name }).from(departments);
    return list
      .sort((a, b) => zhCollator.compare(a.name, b.name))
      .map((d) => ({
        id: d.id,
        name: d.name,
        memberCount: 0,
        projectCount: 0,
        archivedMemberCount: 0,
        archivedProjectCount: 0,
      }));
  });
}
