"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useModalStack } from "@/components/modal-stack";
import {
  accountsApi,
  mutateKeys,
  type AdminAccountUser,
  type ApiError,
  type DepartmentItem,
  type TeamViewScope,
} from "@/lib/api-client";
import { accountErrorMessage } from "@/lib/account-ui/feedback";
import { AccountNotice } from "./form-parts";
import {
  formatTeamScopeBadge,
  sortDepartmentsByName,
  UNASSIGNED_DEPT_NAME,
} from "./department-helpers";

export function TeamScopeDialog({
  user,
  departments,
  onClose,
  returnFocus,
}: {
  user: AdminAccountUser;
  departments: DepartmentItem[];
  onClose: () => void;
  returnFocus: () => void;
}) {
  const ownDeptId = user.department?.id ?? null;
  const sortedDepartments = useMemo(() => sortDepartmentsByName(departments), [departments]);
  const [scope, setScope] = useState<TeamViewScope>(user.teamViewScope);
  const [selectedExtraIds, setSelectedExtraIds] = useState<Set<string>>(
    () =>
      new Set(
        (user.visibleDepartments ?? [])
          .map((d) => d.id)
          .filter((id) => id !== ownDeptId),
      ),
  );
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");

  const close = () => {
    if (!busy.current) onClose();
  };
  useModalStack(true, () => {
    close();
    return true;
  });

  const selectableExtraDepts = useMemo(
    () => sortedDepartments.filter((d) => d.id !== ownDeptId),
    [sortedDepartments, ownDeptId],
  );
  const validDeptIds = useMemo(
    () => new Set(sortedDepartments.map((d) => d.id)),
    [sortedDepartments],
  );
  const extraIds = useMemo(
    () =>
      [...selectedExtraIds].filter((id) => id !== ownDeptId && validDeptIds.has(id)),
    [selectedExtraIds, ownDeptId, validDeptIds],
  );
  const hasSelectableExtraDepts = selectableExtraDepts.length > 0;
  const allExtrasSelected =
    hasSelectableExtraDepts && extraIds.length === selectableExtraDepts.length;
  const canSubmit = scope !== "custom" || extraIds.length > 0;

  function toggleExtra(deptId: string, checked: boolean) {
    if (deptId === ownDeptId) return;
    setError("");
    setSelectedExtraIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(deptId);
      else next.delete(deptId);
      return next;
    });
  }

  function selectAllExtras() {
    if (pending) return;
    setError("");
    setSelectedExtraIds(new Set(selectableExtraDepts.map((d) => d.id)));
  }

  function clearAllExtras() {
    if (pending) return;
    setError("");
    setSelectedExtraIds(new Set());
  }

  async function save() {
    if (busy.current) return;
    if (scope === "custom" && extraIds.length === 0) {
      setError(
        accountErrorMessage({
          error_code: "validation_error",
          message: "custom_requires_extra_department",
        }),
      );
      return;
    }
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const result = await accountsApi.setUserTeamScope(user.id, {
        scope,
        ...(scope === "custom" ? { departmentIds: extraIds } : {}),
      });
      const badge = formatTeamScopeBadge(result.user);
      toast.success(`已更新「${user.name}」的团队可见范围为「${badge.label}」`);
      busy.current = false;
      onClose();
    } catch (err) {
      setError(accountErrorMessage(err));
      const code = (err as Partial<ApiError> | null)?.error_code;
      if (code === "department_not_found" || code === "not_found") {
        mutateKeys(["/api/v1/admin/users", "/api/v1/admin/departments"]);
      }
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent
        className="w-[560px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-32px)] overflow-y-auto p-0 flex flex-col"
        showClose={!pending}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <div className="px-6 pt-5 pb-4 border-b border-ink-150">
          <DialogTitle className="pr-6 break-words">
            配置「{user.name}」的团队可见范围
          </DialogTitle>
          <DialogDescription>
            与站点管理员完全解耦：可按业务需要调整「团队项目」的查看范围，不会授予用户管理或重置密码等系统运维权限。
          </DialogDescription>
        </div>

        <div className="px-6 py-4 space-y-2.5">
          <div className="flex items-center gap-1.5 text-[12px] text-ink-500 pb-0.5">
            <span>当前所属部门：</span>
            {user.department === null ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-ink-800">
                <span
                  aria-hidden
                  className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0"
                />
                {UNASSIGNED_DEPT_NAME}
              </span>
            ) : (
              <span className="font-medium text-ink-900">{user.department.name}</span>
            )}
          </div>

          {/* 档位 1：仅本部门 */}
          <label
            className={`flex items-start gap-2.5 rounded-[var(--radius-md)] border p-3 cursor-pointer transition-colors ${
              scope === "own_dept"
                ? "border-ink-900 bg-ink-50"
                : "border-ink-200 bg-white hover:border-ink-300"
            }`}
          >
            <input
              type="radio"
              name="team-view-scope"
              value="own_dept"
              className="mt-0.5 accent-ink-900"
              checked={scope === "own_dept"}
              disabled={pending}
              onChange={() => {
                setScope("own_dept");
                setError("");
              }}
            />
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-ink-900">仅本部门（默认）</div>
              <p className="text-[12px] text-ink-500 mt-0.5 leading-relaxed">
                仅可查看自己所属部门的团队项目；未归属时不可查看他人团队项目。
              </p>
            </div>
          </label>

          {/* 档位 2：指定多个部门 */}
          <div
            className={`rounded-[var(--radius-md)] border p-3 transition-colors ${
              scope === "custom"
                ? "border-ink-900 bg-ink-50"
                : "border-ink-200 bg-white hover:border-ink-300"
            }`}
          >
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="radio"
                name="team-view-scope"
                value="custom"
                className="mt-0.5 accent-ink-900"
                checked={scope === "custom"}
                disabled={pending}
                onChange={() => {
                  setScope("custom");
                  setError("");
                }}
              />
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-ink-900">指定多个部门</div>
                <p className="text-[12px] text-ink-500 mt-0.5 leading-relaxed">
                  自动包含当前所属部门（如已分配），并可勾选其余额外可见部门（至少勾选 1 个额外部门）。
                </p>
              </div>
            </label>

            {scope === "custom" && (
              <div className="mt-3 pl-6">
                {sortedDepartments.length === 0 ? (
                  <p className="text-[12px] text-ink-500 rounded-[var(--radius-sm)] border border-ink-200 bg-white px-3 py-2">
                    暂无可选部门，请先在「管理部门」中创建部门。
                  </p>
                ) : (
                  <>
                    {hasSelectableExtraDepts && (
                      <div className="flex items-center justify-between gap-2 mb-1.5 text-[11.5px] text-ink-500">
                        <span className="tabular-nums">
                          已选 <strong className="font-medium text-ink-800">{extraIds.length}</strong> /{" "}
                          {selectableExtraDepts.length} 个额外部门
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={pending || allExtrasSelected}
                            onClick={selectAllExtras}
                            className="text-ink-600 hover:text-ink-950 disabled:opacity-40 disabled:cursor-default cursor-pointer transition-colors"
                          >
                            全选其余
                          </button>
                          <span className="text-ink-300 select-none" aria-hidden>
                            ·
                          </span>
                          <button
                            type="button"
                            disabled={pending || extraIds.length === 0}
                            onClick={clearAllExtras}
                            className="text-ink-600 hover:text-ink-950 disabled:opacity-40 disabled:cursor-default cursor-pointer transition-colors"
                          >
                            清空
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-2 gap-y-0.5 rounded-[var(--radius-sm)] border border-ink-200 bg-white p-2 max-h-[228px] overflow-y-auto">
                      {sortedDepartments.map((dept) => {
                        const isOwn = dept.id === ownDeptId;
                        const checked = isOwn || selectedExtraIds.has(dept.id);
                        return (
                          <label
                            key={dept.id}
                            className={`flex items-center gap-2 rounded-[var(--radius-sm)] px-1.5 py-1 text-[12.5px] min-w-0 transition-colors ${
                              isOwn
                                ? "text-ink-400 cursor-default"
                                : "text-ink-800 hover:bg-ink-50 cursor-pointer"
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="accent-ink-900 shrink-0"
                              checked={checked}
                              disabled={pending || isOwn}
                              onChange={(event) =>
                                toggleExtra(dept.id, event.target.checked)
                              }
                            />
                            <span className="truncate" title={dept.name}>
                              {dept.name}
                            </span>
                            {isOwn && (
                              <span className="shrink-0 rounded-[var(--radius-sm)] bg-ink-100 px-1.5 py-0.5 text-[10px] text-ink-500">
                                当前所属
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </>
                )}

                {!hasSelectableExtraDepts ? (
                  <p className="flex items-center gap-1.5 text-[11.5px] text-ink-600 mt-2">
                    <span
                      aria-hidden
                      className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0"
                    />
                    <span>暂无除当前所属部门外的其他部门可供勾选，请先在「管理部门」中新增部门。</span>
                  </p>
                ) : extraIds.length === 0 ? (
                  <p className="text-[11.5px] text-ink-500 mt-2">
                    请至少勾选 1 个除当前所属部门外的额外部门后保存。
                  </p>
                ) : user.department ? (
                  <p className="text-[11.5px] text-ink-500 mt-2">
                    已自动包含当前所属部门「{user.department.name}」。
                  </p>
                ) : null}
              </div>
            )}
          </div>

          {/* 档位 3：全部部门 */}
          <label
            className={`flex items-start gap-2.5 rounded-[var(--radius-md)] border p-3 cursor-pointer transition-colors ${
              scope === "all"
                ? "border-ink-900 bg-ink-50"
                : "border-ink-200 bg-white hover:border-ink-300"
            }`}
          >
            <input
              type="radio"
              name="team-view-scope"
              value="all"
              className="mt-0.5 accent-ink-900"
              checked={scope === "all"}
              disabled={pending}
              onChange={() => {
                setScope("all");
                setError("");
              }}
            />
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-ink-900">
                全部部门（含未归属）
              </div>
              <p className="text-[12px] text-ink-500 mt-0.5 leading-relaxed">
                可查看全站所有部门（含未归属）及未来新增部门的团队项目，
                <strong className="font-medium text-ink-700">不授予站点管理员权限</strong>
                （适用于大部门经理/总监）。
              </p>
            </div>
          </label>

          <AccountNotice error>{error}</AccountNotice>
        </div>

        <div className="flex justify-end gap-2 px-6 py-3.5 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
          <Button variant="ghost" disabled={pending} onClick={close}>
            取消
          </Button>
          <Button onClick={save} disabled={pending || !canSubmit}>
            {pending ? "保存中…" : "保存可见范围"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
