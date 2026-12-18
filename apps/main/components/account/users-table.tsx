"use client";

import { useMemo, useRef, useState } from "react";
import { Building2, Lock, Search, SlidersHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectPopover, type SelectPopoverOption } from "@/components/ui/select-popover";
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
import { AccountNotice } from "./form-parts";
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
import {
  buildRoleSelectOptions,
  isRoleTransitionAllowed,
  RoleChangeDialog,
} from "./role-change-dialog";
import { TeamScopeDialog } from "./team-scope-dialog";

type ConfirmablePlan = Extract<DepartmentChangePlan, { kind: "first_assign" | "transfer" }>;

const SCOPE_TRIGGER_CLASSES = {
  all: "bg-[color:var(--color-accent-bg)] text-[color:var(--color-accent)] border-[color:var(--color-accent)]/25 hover:border-[color:var(--color-accent)]/50",
  custom: "bg-ink-100 text-ink-900 border-ink-300 hover:border-ink-400 hover:bg-ink-150",
  own: "bg-white text-ink-600 border-ink-200 hover:border-ink-300 hover:text-ink-900 hover:bg-ink-50",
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
  const [roleChangeTarget, setRoleChangeTarget] = useState<{
    user: AdminAccountUser;
    nextRole: "admin" | "editor";
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const deptMgrTrigger = useRef<HTMLButtonElement | null>(null);
  const resetTrigger = useRef<HTMLButtonElement | null>(null);
  const scopeTrigger = useRef<HTMLButtonElement | null>(null);
  const deptChangeTrigger = useRef<HTMLButtonElement | null>(null);
  const roleChangeTrigger = useRef<HTMLButtonElement | null>(null);

  const effectiveDeptFilter =
    deptFilter &&
    deptFilter !== "unassigned" &&
    !sortedDepartments.some((d) => d.id === deptFilter)
      ? ""
      : deptFilter;

  const activeAdminCount = useMemo(
    () => users.filter((u) => u.role === "admin").length,
    [users],
  );
  const usableAdminCount = useMemo(
    () => users.filter((u) => u.role === "admin" && u.passwordMode === "personal").length,
    [users],
  );
  const unassignedCount = useMemo(
    () => users.filter((u) => u.department === null).length,
    [users],
  );
  const visibleUsers = useMemo(
    () => filterAdminUsers(users, effectiveDeptFilter, search),
    [users, effectiveDeptFilter, search],
  );

  const deptFilterOptions = useMemo<SelectPopoverOption[]>(
    () => [
      { value: "", label: "全部部门", meta: `${users.length}` },
      ...sortedDepartments.map((dept, index) => ({
        value: dept.id,
        label: dept.name,
        meta: `${dept.memberCount}`,
        separatorBefore: index === 0,
      })),
      {
        value: "unassigned",
        label: UNASSIGNED_DEPT_NAME,
        meta: `${unassignedCount}`,
        dotTone: "warning",
        separatorBefore: true,
      },
    ],
    [sortedDepartments, users.length, unassignedCount],
  );

  const baseRowDeptOptions = useMemo<SelectPopoverOption[]>(
    () => [
      ...sortedDepartments.map((dept) => ({
        value: dept.id,
        label: dept.name,
      })),
      {
        value: "",
        label: UNASSIGNED_DEPT_NAME,
        dotTone: "warning",
        separatorBefore: sortedDepartments.length > 0,
      },
    ],
    [sortedDepartments],
  );

  const hasActiveFilter = Boolean(effectiveDeptFilter || search.trim());
  const loadError = usersError ?? deptsError;

  async function handleDepartmentSelect(
    user: AdminAccountUser,
    rawDeptId: string,
    triggerEl: HTMLButtonElement | null,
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

    deptChangeTrigger.current = triggerEl;
    setDeptChangeTarget({ user, plan });
  }

  function handleRoleSelect(
    user: AdminAccountUser,
    rawRole: string,
    triggerEl: HTMLButtonElement | null,
  ) {
    if (rawRole !== "admin" && rawRole !== "editor") return;
    if (!isRoleTransitionAllowed(user, rawRole, usableAdminCount)) return;
    setInlineError("");
    roleChangeTrigger.current = triggerEl;
    setRoleChangeTarget({ user, nextRole: rawRole });
  }

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] text-ink-500 leading-relaxed">
        按注册时间倒序显示。点击行内角色、部门或可见范围即可调整权限与归属；系统至少需保留 1 位管理员，重置密码仅适用于其他账号。
      </p>

      {/* 顶部工具栏：人数统计 + 管理员统计 + 未归属快捷筛选 + 部门筛选 + 搜索 + 管理部门 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 text-[12.5px] text-ink-500">
          <span className="tabular-nums">
            共 <strong className="font-medium text-ink-900">{users.length}</strong> 人
          </span>
          <span className="text-ink-300 select-none" aria-hidden>
            ·
          </span>
          <span
            data-testid="admin-count-summary"
            className="inline-flex items-center gap-1.5 text-[12px] text-ink-600 tabular-nums"
          >
            <span>
              <strong className="font-semibold text-ink-950">{activeAdminCount}</strong> 位管理员
            </span>
            {usableAdminCount <= 1 ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-ink-200 bg-ink-100 px-1.5 py-0.5 text-[11px] leading-none text-ink-500">
                <Lock size={10} strokeWidth={2} aria-hidden className="text-ink-400 shrink-0" />
                <span>至少保留 1 位</span>
              </span>
            ) : null}
          </span>
          <span className="text-ink-300 select-none" aria-hidden>
            ·
          </span>
          {unassignedCount > 0 ? (
            <button
              type="button"
              aria-pressed={effectiveDeptFilter === "unassigned"}
              onClick={() =>
                setDeptFilter((prev) => (prev === "unassigned" ? "" : "unassigned"))
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 focus-visible:ring-offset-1 ${
                effectiveDeptFilter === "unassigned"
                  ? "border-ink-900 bg-ink-900 text-ink-50"
                  : "border-ink-200 bg-white text-ink-700 hover:border-ink-300 hover:bg-ink-50"
              }`}
            >
              <span
                aria-hidden
                className="w-1.5 h-1.5 rounded-full shrink-0 bg-[color:var(--color-warning)]"
              />
              <span>{unassignedCount} 人未归属</span>
              {effectiveDeptFilter === "unassigned" ? (
                <X size={11} aria-hidden className="ml-0.5 opacity-80" />
              ) : null}
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-500">
              <span
                aria-hidden
                className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-success)] shrink-0"
              />
              <span>全员已分配部门</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SelectPopover
            value={effectiveDeptFilter}
            options={deptFilterOptions}
            onValueChange={(next) => setDeptFilter(next)}
            ariaLabel="按部门筛选"
            prefixLabel="部门："
            searchable="auto"
            searchPlaceholder="搜索部门名称…"
            emptyText="无匹配部门"
            active={Boolean(effectiveDeptFilter)}
            testId="admin-dept-filter"
            popoverTestId="admin-dept-filter-popover"
            triggerClassName="min-w-[156px] max-w-[220px]"
            contentClassName="w-[236px]"
          />

          <div className="relative">
            <Search
              size={13}
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400"
            />
            <Input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && search) {
                  event.preventDefault();
                  setSearch("");
                }
              }}
              placeholder="按姓名或邮箱搜索"
              aria-label="按姓名或邮箱搜索"
              className="w-[196px] pl-8 pr-7 text-[12.5px]"
            />
            {search ? (
              <button
                type="button"
                aria-label="清空账号搜索"
                onClick={() => {
                  setSearch("");
                  searchInputRef.current?.focus();
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded-[var(--radius-sm)] text-ink-400 hover:text-ink-800 hover:bg-ink-100 transition-colors cursor-pointer"
              >
                <X size={12} />
              </button>
            ) : null}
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

      <div className="bg-white border border-ink-200 rounded-[var(--radius-lg)] shadow-[var(--shadow-sm)] overflow-x-auto">
        <table className="w-full text-left text-[12px] whitespace-nowrap">
          <thead className="border-b border-ink-200 bg-ink-50/60 text-[11.5px] text-ink-500">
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
                <th
                  key={label}
                  className="font-medium py-2.5 pr-4 first:pl-5 last:pr-5"
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-150">
            {visibleUsers.map((user) => {
              const isSelf = user.id === currentUserId;
              const isSavingDept = savingUserIds.has(user.id);
              const isSoleAdmin =
                user.role === "admin" &&
                (user.passwordMode === "personal" ? usableAdminCount <= 1 : usableAdminCount < 1);
              const isSharedEditor = user.role === "editor" && user.passwordMode === "shared";
              const roleOptions = buildRoleSelectOptions(user, usableAdminCount);
              const roleTriggerTitle = isSoleAdmin
                ? "系统至少需保留 1 位管理员，暂不可降级为编辑者"
                : isSharedEditor
                  ? "该账号仍在使用团队共享密码，需先设置个人密码后方可设为管理员"
                  : `点击调整 ${user.name} 的站点角色`;
              const scopeBadge = formatTeamScopeBadge(user);
              const missingDeptOption =
                user.department !== null &&
                !sortedDepartments.some((d) => d.id === user.department?.id)
                  ? user.department
                  : null;
              const rowDeptOptions: readonly SelectPopoverOption[] = missingDeptOption
                ? [{ value: missingDeptOption.id, label: missingDeptOption.name }, ...baseRowDeptOptions]
                : baseRowDeptOptions;

              return (
                <tr key={user.id} className="hover:bg-ink-50/70 transition-colors">
                  <td className="py-3 pl-5 pr-4 font-medium text-ink-900">
                    <span className="block max-w-[144px] truncate" title={user.name}>
                      {user.name}
                      {isSelf && <span className="text-ink-400 font-normal">（本人）</span>}
                    </span>
                  </td>
                  <td className="py-3 pr-4 text-ink-500">
                    <span
                      className="block max-w-[180px] truncate"
                      title={user.email ?? undefined}
                    >
                      {user.email ?? "未填写"}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4">
                    <SelectPopover
                      variant="inline"
                      value={user.role}
                      options={roleOptions}
                      onValueChange={(nextValue, triggerEl) =>
                        handleRoleSelect(user, nextValue, triggerEl)
                      }
                      ariaLabel={`设置 ${user.name} 的角色`}
                      triggerTitle={roleTriggerTitle}
                      trailingIcon={
                        isSoleAdmin ? (
                          <Lock size={11} strokeWidth={2} aria-hidden className="text-ink-400" />
                        ) : undefined
                      }
                      searchable={false}
                      testId={`user-role-select-${user.id}`}
                      popoverTestId={`user-role-popover-${user.id}`}
                      triggerClassName={
                        user.role === "admin"
                          ? "min-w-[96px] text-ink-950 font-medium"
                          : "min-w-[96px]"
                      }
                      contentClassName="w-[236px]"
                    />
                  </td>
                  <td className="py-2.5 pr-4">
                    <SelectPopover
                      variant="inline"
                      value={user.department?.id ?? ""}
                      options={rowDeptOptions}
                      disabled={isSavingDept}
                      onValueChange={(nextValue, triggerEl) =>
                        void handleDepartmentSelect(user, nextValue, triggerEl)
                      }
                      ariaLabel={`设置 ${user.name} 的所属部门`}
                      searchable="auto"
                      searchPlaceholder="搜索部门…"
                      emptyText="无匹配部门"
                      testId={`user-dept-select-${user.id}`}
                      popoverTestId={`user-dept-popover-${user.id}`}
                      triggerClassName="min-w-[116px] max-w-[164px]"
                      contentClassName="w-[216px]"
                    />
                  </td>
                  <td className="py-2.5 pr-4">
                    {user.role === "admin" ? (
                      <span
                        title={scopeBadge.title}
                        className="text-[12px] text-ink-400"
                      >
                        {scopeBadge.label}
                      </span>
                    ) : (
                      <button
                        type="button"
                        title={scopeBadge.title}
                        aria-label={`配置 ${user.name} 的团队可见范围`}
                        onClick={(event) => {
                          scopeTrigger.current = event.currentTarget;
                          setScopeTarget(user);
                        }}
                        className={`group/scope inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 focus-visible:ring-offset-1 ${
                          SCOPE_TRIGGER_CLASSES[
                            scopeBadge.tone === "admin" ? "own" : scopeBadge.tone
                          ]
                        }`}
                      >
                        <span>{scopeBadge.label}</span>
                        <SlidersHorizontal
                          size={10}
                          strokeWidth={2.2}
                          aria-hidden
                          className="opacity-45 group-hover/scope:opacity-100 transition-opacity shrink-0"
                        />
                      </button>
                    )}
                  </td>
                  <td className="py-3 pr-4 font-mono text-[11px] text-ink-500 tabular-nums">
                    {user.createdAt.slice(0, 19).replace("T", " ")}
                  </td>
                  <td className="py-3 pr-4 text-ink-600">
                    {user.passwordMode === "shared" ? "团队共享密码" : "个人密码"}
                  </td>
                  <td className="py-2.5 pr-5">
                    {isSelf ? (
                      <span className="text-ink-300">—</span>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="-ml-2.5 text-ink-600 hover:text-ink-900"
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
                <td colSpan={8} className="py-10 text-center text-[12.5px] text-ink-400">
                  <span>没有符合条件的账号</span>
                  {hasActiveFilter && (
                    <button
                      type="button"
                      className="ml-2 text-ink-700 underline underline-offset-2 hover:text-ink-900 cursor-pointer"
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

      {roleChangeTarget && (
        <RoleChangeDialog
          key={`${roleChangeTarget.user.id}:${roleChangeTarget.nextRole}`}
          user={users.find((u) => u.id === roleChangeTarget.user.id) ?? roleChangeTarget.user}
          nextRole={roleChangeTarget.nextRole}
          isSelf={roleChangeTarget.user.id === currentUserId}
          remainingAdmins={users.filter(
            (u) =>
              u.role === "admin" &&
              u.passwordMode === "personal" &&
              u.id !== roleChangeTarget.user.id,
          )}
          onClose={() => setRoleChangeTarget(null)}
          returnFocus={() => roleChangeTrigger.current?.focus()}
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
        className="w-[480px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-32px)] overflow-y-auto p-0 flex flex-col"
        showClose={!pending}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <div className="px-6 pt-5 pb-4 border-b border-ink-150">
          <DialogTitle className="pr-6 break-words">
            {result ? "密码已重置" : `将「${user.name}」的密码重置为 600109？`}
          </DialogTitle>
          <DialogDescription>该用户原有的主站登录会话将在 60 秒内失效。</DialogDescription>
        </div>

        <div className="px-6 py-4 space-y-3.5">
          {result ? (
            <div className="space-y-3">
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
              <p className="text-[11.5px] text-ink-500">
                请通过可信渠道告知本人，固定密码可能被他人猜到。
              </p>
            </div>
          ) : (
            <label className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-ink-200 bg-ink-50/70 p-3 text-[12.5px] text-ink-700 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 accent-ink-900"
                checked={revokeApiTokens}
                disabled={pending}
                onChange={(event) => setRevokeApiTokens(event.target.checked)}
              />
              <span>
                <span className="font-medium text-ink-900">同时撤销该用户全部 API Token</span>
                <span className="block text-[11.5px] text-ink-500 mt-1">
                  勾选后，CLI、G-canvas 等工具需要重新登录授权。
                </span>
              </span>
            </label>
          )}
          <p className="text-[11.5px] text-ink-500 leading-relaxed">
            不影响项目数据与成员身份；已签发的预览会话不在本次退出范围。
          </p>
          <AccountNotice error>{error}</AccountNotice>
        </div>

        <div className="flex justify-end gap-2 px-6 py-3.5 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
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
