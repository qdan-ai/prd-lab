"use client";

import { useMemo, useRef, useState } from "react";
import { Building2, Search } from "lucide-react";
import { toast } from "sonner";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useModalStack } from "@/components/modal-stack";
import {
  accountsApi,
  mutateKeys,
  type AccountUser,
  type AdminAccountUser,
  type ApiError,
  type DepartmentItem,
  type PasswordResetResult,
} from "@/lib/api-client";
import { accountErrorMessage } from "@/lib/account-ui/feedback";
import { accountCard, AccountNotice } from "./form-parts";
import {
  filterAdminUsers,
  formatTeamScopeBadge,
  planDepartmentChange,
  sortDepartmentsByName,
  UNASSIGNED_DEPT_NAME,
  type DepartmentChangePlan,
} from "./department-helpers";
import { DepartmentsDialog } from "./departments-dialog";
import { DepartmentChangeDialog } from "./department-change-dialog";
import { TeamScopeDialog } from "./team-scope-dialog";

type ConfirmablePlan = Extract<DepartmentChangePlan, { kind: "first_assign" | "transfer" }>;

const SCOPE_BADGE_CLASSES = {
  admin: "bg-ink-100 text-ink-500 border-ink-200",
  all: "bg-[color:var(--color-accent-bg)] text-blue-700 border-blue-200",
  custom: "bg-violet-50 text-violet-700 border-violet-200",
  own: "bg-ink-50 text-ink-700 border-ink-200",
} as const;

export function UsersTable({
  initialUsers,
  initialDepartments,
  currentUserId,
}: {
  initialUsers: AdminAccountUser[];
  initialDepartments: DepartmentItem[];
  currentUserId: string;
}) {
  const { data: usersData, error: usersError } = useSWR(
    "/api/v1/admin/users",
    accountsApi.users,
    { fallbackData: { users: initialUsers }, shouldRetryOnError: false },
  );
  const { data: deptsData, error: deptsError } = useSWR(
    "/api/v1/admin/departments",
    accountsApi.departments,
    { fallbackData: { departments: initialDepartments }, shouldRetryOnError: false },
  );

  const users = usersData.users;
  const sortedDepartments = useMemo(
    () => sortDepartmentsByName(deptsData.departments),
    [deptsData.departments],
  );

  const [deptFilter, setDeptFilter] = useState("");
  const [search, setSearch] = useState("");
  const [inlineError, setInlineError] = useState("");
  const [savingUserIds, setSavingUserIds] = useState<ReadonlySet<string>>(() => new Set());
  const savingUserIdsRef = useRef<Set<string>>(new Set());

  const [deptMgrOpen, setDeptMgrOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<AccountUser | null>(null);
  const [scopeTarget, setScopeTarget] = useState<AdminAccountUser | null>(null);
  const [deptChangeTarget, setDeptChangeTarget] = useState<{
    user: AdminAccountUser;
    plan: ConfirmablePlan;
  } | null>(null);

  const deptMgrTrigger = useRef<HTMLButtonElement | null>(null);
  const resetTrigger = useRef<HTMLButtonElement | null>(null);
  const scopeTrigger = useRef<HTMLButtonElement | null>(null);
  const deptChangeTrigger = useRef<HTMLSelectElement | null>(null);

  const effectiveDeptFilter =
    deptFilter &&
    deptFilter !== "unassigned" &&
    !sortedDepartments.some((d) => d.id === deptFilter)
      ? ""
      : deptFilter;

  const unassignedCount = useMemo(
    () => users.filter((u) => u.department === null).length,
    [users],
  );
  const visibleUsers = useMemo(
    () => filterAdminUsers(users, effectiveDeptFilter, search),
    [users, effectiveDeptFilter, search],
  );

  const hasActiveFilter = Boolean(effectiveDeptFilter || search.trim());
  const loadError = usersError ?? deptsError;

  async function handleDepartmentSelect(
    user: AdminAccountUser,
    rawDeptId: string,
    selectElement: HTMLSelectElement,
  ) {
    const nextDepartmentId = rawDeptId || null;
    const plan = planDepartmentChange(user, nextDepartmentId, sortedDepartments);
    if (plan.kind === "noop") return;

    setInlineError("");

    if (plan.kind === "immediate") {
      if (savingUserIdsRef.current.has(user.id)) return;
      savingUserIdsRef.current.add(user.id);
      setSavingUserIds(new Set(savingUserIdsRef.current));
      try {
        const result = await accountsApi.setUserDepartment(user.id, {
          departmentId: plan.targetDepartmentId,
          migrateUnassignedProjects: false,
        });
        const fallbackNote =
          user.teamViewScope === "custom" && result.user.teamViewScope === "own_dept"
            ? "（可见范围已自动回退为「仅本部门」）"
            : "";
        toast.success(`已将「${user.name}」分配至「${plan.targetDepartmentName}」${fallbackNote}`);
      } catch (err) {
        setInlineError(accountErrorMessage(err));
        const code = (err as Partial<ApiError> | null)?.error_code;
        if (
          code === "user_already_assigned" ||
          code === "department_not_found" ||
          code === "not_found"
        ) {
          mutateKeys(["/api/v1/admin/users", "/api/v1/admin/departments"]);
        }
      } finally {
        savingUserIdsRef.current.delete(user.id);
        setSavingUserIds(new Set(savingUserIdsRef.current));
      }
      return;
    }

    deptChangeTrigger.current = selectElement;
    setDeptChangeTarget({ user, plan });
  }

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-ink-500 leading-relaxed">
        按注册时间倒序显示。可为所有账号（含管理员本人）调整所属部门，并为普通账号独立配置团队项目可见范围；重置密码仅适用于其他账号，本人密码请在个人资料中修改。
      </p>

      {/* 顶部工具栏：统计与未归属筛选胶囊 + 部门筛选 + 搜索 + 管理部门 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-ink-200 bg-white px-2.5 py-1 text-[12px] text-ink-700 tabular-nums">
            共 {users.length} 人
          </span>
          {unassignedCount > 0 ? (
            <button
              type="button"
              aria-pressed={effectiveDeptFilter === "unassigned"}
              onClick={() =>
                setDeptFilter((prev) => (prev === "unassigned" ? "" : "unassigned"))
              }
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer tabular-nums ${
                effectiveDeptFilter === "unassigned"
                  ? "border-amber-600 bg-amber-500 text-white"
                  : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
              }`}
            >
              <span>{unassignedCount} 人未归属</span>
              <span>{effectiveDeptFilter === "unassigned" ? "✓" : "· 点击筛选"}</span>
            </button>
          ) : (
            <span className="inline-flex items-center rounded-full border border-emerald-200 bg-[color:var(--color-success-bg)] px-2.5 py-1 text-[12px] text-[color:var(--color-success)]">
              全员已分配部门
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="按部门筛选"
            value={effectiveDeptFilter}
            onChange={(event) => setDeptFilter(event.target.value)}
            className="h-8 min-w-[144px] rounded-[var(--radius-md)] border border-ink-200 bg-white px-2.5 text-[12.5px] text-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900"
          >
            <option value="">全部部门</option>
            {sortedDepartments.map((dept) => (
              <option key={dept.id} value={dept.id}>
                {dept.name}
              </option>
            ))}
            <option value="unassigned">{UNASSIGNED_DEPT_NAME}</option>
          </select>

          <div className="relative">
            <Search
              size={13}
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400"
            />
            <Input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="按姓名或邮箱搜索"
              aria-label="按姓名或邮箱搜索"
              className="w-[196px] pl-8 text-[12.5px]"
            />
          </div>

          <Button
            type="button"
            variant="primary"
            onClick={(event) => {
              deptMgrTrigger.current = event.currentTarget;
              setDeptMgrOpen(true);
            }}
          >
            <Building2 size={14} aria-hidden />
            <span>管理部门（{sortedDepartments.length}）</span>
          </Button>
        </div>
      </div>

      <AccountNotice error>{loadError ? accountErrorMessage(loadError) : ""}</AccountNotice>
      <AccountNotice error>{inlineError}</AccountNotice>

      <div className={`${accountCard} overflow-x-auto`}>
        <table className="w-full text-left text-[12px] whitespace-nowrap">
          <thead className="text-ink-500">
            <tr>
              {[
                "姓名",
                "邮箱",
                "角色",
                "所属部门",
                "团队可见范围",
                "注册时间（UTC）",
                "密码状态",
                "操作",
              ].map((label) => (
                <th key={label} className="font-medium pb-3 pr-4 last:pr-0">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleUsers.map((user) => {
              const isSelf = user.id === currentUserId;
              const isSavingDept = savingUserIds.has(user.id);
              const scopeBadge = formatTeamScopeBadge(user);
              const missingDeptOption =
                user.department !== null &&
                !sortedDepartments.some((d) => d.id === user.department?.id)
                  ? user.department
                  : null;

              return (
                <tr key={user.id} className="border-t border-ink-150">
                  <td className="py-3 pr-4 font-medium text-ink-900">
                    <span className="block max-w-[140px] truncate" title={user.name}>
                      {user.name}
                      {isSelf && <span className="text-ink-400 font-normal">（本人）</span>}
                    </span>
                  </td>
                  <td className="py-3 pr-4 text-ink-600">
                    <span
                      className="block max-w-[175px] truncate"
                      title={user.email ?? undefined}
                    >
                      {user.email ?? "未填写"}
                    </span>
                  </td>
                  <td className="py-3 pr-4 text-ink-800">
                    {user.role === "admin" ? "管理员" : "编辑者"}
                  </td>
                  <td className="py-3 pr-4">
                    <select
                      aria-label={`设置 ${user.name} 的所属部门`}
                      value={user.department?.id ?? ""}
                      disabled={isSavingDept}
                      onChange={(event) =>
                        void handleDepartmentSelect(
                          user,
                          event.target.value,
                          event.currentTarget,
                        )
                      }
                      className={`h-7 min-w-[124px] max-w-[168px] rounded-[var(--radius-sm)] border px-2 text-[12px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 disabled:opacity-50 ${
                        user.department === null
                          ? "border-amber-300 bg-amber-50 text-amber-800"
                          : "border-ink-200 bg-white text-ink-800 hover:border-ink-300"
                      }`}
                    >
                      <option value="">{UNASSIGNED_DEPT_NAME}</option>
                      {missingDeptOption && (
                        <option value={missingDeptOption.id}>{missingDeptOption.name}</option>
                      )}
                      {sortedDepartments.map((dept) => (
                        <option key={dept.id} value={dept.id}>
                          {dept.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-3 pr-4">
                    {user.role === "admin" ? (
                      <span
                        title={scopeBadge.title}
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium ${SCOPE_BADGE_CLASSES.admin}`}
                      >
                        {scopeBadge.label}
                      </span>
                    ) : (
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          title={scopeBadge.title}
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium ${SCOPE_BADGE_CLASSES[scopeBadge.tone]}`}
                        >
                          {scopeBadge.label}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-[11.5px] text-ink-600"
                          aria-label={`配置 ${user.name} 的团队可见范围`}
                          onClick={(event) => {
                            scopeTrigger.current = event.currentTarget;
                            setScopeTarget(user);
                          }}
                        >
                          配置
                        </Button>
                      </div>
                    )}
                  </td>
                  <td className="py-3 pr-4 font-mono text-[11px] text-ink-600">
                    {user.createdAt.slice(0, 19).replace("T", " ")}
                  </td>
                  <td className="py-3 pr-4 text-ink-700">
                    {user.passwordMode === "shared" ? "团队共享密码" : "个人密码"}
                  </td>
                  <td className="py-3">
                    {isSelf ? (
                      <span className="text-ink-400">—</span>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={(event) => {
                          resetTrigger.current = event.currentTarget;
                          setResetTarget(user);
                        }}
                      >
                        重置密码
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
            {visibleUsers.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-[12.5px] text-ink-400">
                  <span>没有符合条件的账号</span>
                  {hasActiveFilter && (
                    <button
                      type="button"
                      className="ml-2 text-ink-700 underline hover:text-ink-900 cursor-pointer"
                      onClick={() => {
                        setDeptFilter("");
                        setSearch("");
                      }}
                    >
                      清空筛选
                    </button>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {deptMgrOpen && (
        <DepartmentsDialog
          departments={sortedDepartments}
          onClose={() => setDeptMgrOpen(false)}
          returnFocus={() => deptMgrTrigger.current?.focus()}
          onFilterByDepartment={(deptId) => setDeptFilter(deptId)}
        />
      )}

      {deptChangeTarget && (
        <DepartmentChangeDialog
          key={`${deptChangeTarget.user.id}:${deptChangeTarget.plan.targetDepartmentId ?? "unassigned"}`}
          user={deptChangeTarget.user}
          plan={deptChangeTarget.plan}
          onClose={() => setDeptChangeTarget(null)}
          returnFocus={() => deptChangeTrigger.current?.focus()}
        />
      )}

      {scopeTarget && (
        <TeamScopeDialog
          key={scopeTarget.id}
          user={scopeTarget}
          departments={sortedDepartments}
          onClose={() => setScopeTarget(null)}
          returnFocus={() => scopeTrigger.current?.focus()}
        />
      )}

      {resetTarget && (
        <ResetPasswordDialog
          key={resetTarget.id}
          user={resetTarget}
          onClose={() => setResetTarget(null)}
          returnFocus={() => resetTrigger.current?.focus()}
        />
      )}
    </div>
  );
}

function ResetPasswordDialog({
  user,
  onClose,
  returnFocus,
}: {
  user: AccountUser;
  onClose: () => void;
  returnFocus: () => void;
}) {
  // This component is mounted anew for each dialog, so revocation never carries over.
  const [revokeApiTokens, setRevokeApiTokens] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PasswordResetResult | null>(null);
  const [copied, setCopied] = useState(false);
  const close = () => {
    if (!busy.current) onClose();
  };
  useModalStack(true, () => {
    close();
    return true;
  });
  async function reset() {
    if (busy.current || result) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      setResult(await accountsApi.resetPassword(user.id, revokeApiTokens));
    } catch (error) {
      setError(accountErrorMessage(error));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  async function copy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(
        `账号：${result.user.name}\n邮箱：${result.user.email ?? "未填写"}\n密码：${result.password}`,
      );
      setCopied(true);
      setError("");
    } catch {
      setError("复制失败，请手动复制上方账号信息");
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="w-[480px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-32px)] overflow-y-auto p-5"
        showClose={!pending}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogTitle className="pr-6 break-words">
          {result ? "密码已重置" : `将「${user.name}」的密码重置为 600109？`}
        </DialogTitle>
        <DialogDescription>该用户原有的主站登录会话将在 60 秒内失效。</DialogDescription>
        {result ? (
          <div className="space-y-3 mt-4">
            <dl className="text-[13px] bg-ink-50 border border-ink-200 rounded-[var(--radius-md)] p-3 space-y-2 break-all">
              <div>
                <dt className="inline text-ink-500">账号：</dt>
                <dd className="inline">{result.user.name}</dd>
              </div>
              <div>
                <dt className="inline text-ink-500">邮箱：</dt>
                <dd className="inline">{result.user.email ?? "未填写"}</dd>
              </div>
              <div>
                <dt className="inline text-ink-500">密码：</dt>
                <dd className="inline font-mono">{result.password}</dd>
              </div>
            </dl>
            <AccountNotice>
              {result.apiTokensRevoked
                ? "已撤销该用户全部 API Token。CLI、G-canvas 等工具需要重新登录授权。"
                : "已保留工具授权，无需重新授权。"}
            </AccountNotice>
            <p className="text-[11px] text-ink-500">
              请通过可信渠道告知本人，固定密码可能被他人猜到。
            </p>
          </div>
        ) : (
          <label className="flex items-start gap-2 mt-5 text-[12px] text-ink-700">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={revokeApiTokens}
              disabled={pending}
              onChange={(event) => setRevokeApiTokens(event.target.checked)}
            />
            <span>
              同时撤销该用户全部 API Token
              <span className="block text-ink-500 mt-1">
                勾选后，CLI、G-canvas 等工具需要重新登录授权。
              </span>
            </span>
          </label>
        )}
        <p className="text-[11px] text-ink-500 leading-relaxed my-4">
          不影响项目数据与成员身份；已签发的预览会话不在本次退出范围。
        </p>
        <AccountNotice error>{error}</AccountNotice>
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="ghost" disabled={pending} onClick={close}>
            {result ? "完成" : "取消"}
          </Button>
          {result ? (
            <Button onClick={copy}>{copied ? "已复制" : "复制账号信息"}</Button>
          ) : (
            <Button onClick={reset} disabled={pending}>
              {pending ? "重置中…" : "确认重置"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
