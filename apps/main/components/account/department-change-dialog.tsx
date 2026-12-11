"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useModalStack } from "@/components/modal-stack";
import { accountsApi, mutateKeys, type AdminAccountUser, type ApiError } from "@/lib/api-client";
import { accountErrorMessage } from "@/lib/account-ui/feedback";
import { AccountNotice } from "./form-parts";
import type { DepartmentChangePlan } from "./department-helpers";

type ConfirmablePlan = Extract<DepartmentChangePlan, { kind: "first_assign" | "transfer" }>;

export function DepartmentChangeDialog({
  user,
  plan,
  onClose,
  returnFocus,
}: {
  user: AdminAccountUser;
  plan: ConfirmablePlan;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const [migrate, setMigrate] = useState(plan.kind === "first_assign" ? plan.defaultMigrate : false);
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

  async function confirm() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      if (plan.kind === "first_assign") {
        const result = await accountsApi.setUserDepartment(user.id, {
          departmentId: plan.targetDepartmentId,
          migrateUnassignedProjects: migrate,
        });
        const fallbackNote =
          user.teamViewScope === "custom" && result.user.teamViewScope === "own_dept"
            ? "（可见范围已自动回退为「仅本部门」）"
            : "";
        toast.success(
          result.migratedProjectCount > 0
            ? `已将「${user.name}」及 ${result.migratedProjectCount} 个未归属历史项目归入「${plan.targetDepartmentName}」${fallbackNote}`
            : `已将「${user.name}」分配至「${plan.targetDepartmentName}」${fallbackNote}`,
        );
      } else {
        const result = await accountsApi.setUserDepartment(user.id, {
          departmentId: plan.targetDepartmentId,
        });
        const fallbackNote =
          user.teamViewScope === "custom" && result.user.teamViewScope === "own_dept"
            ? "（可见范围已自动回退为「仅本部门」）"
            : "";
        toast.success(
          `已将「${user.name}」调整至「${plan.targetDepartmentName}」${fallbackNote}`,
        );
      }
      busy.current = false;
      onClose();
    } catch (err) {
      setError(accountErrorMessage(err));
      const code = (err as Partial<ApiError> | null)?.error_code;
      if (
        code === "user_already_assigned" ||
        code === "department_not_found" ||
        code === "not_found"
      ) {
        mutateKeys(["/api/v1/admin/users", "/api/v1/admin/departments"]);
      }
      busy.current = false;
      setPending(false);
    }
  }

  const extraNames = plan.extraVisibleDepartments.map((d) => d.name).join("、");

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent
        className="w-[510px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-32px)] overflow-y-auto p-0 flex flex-col"
        showClose={!pending}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <div className="px-6 pt-5 pb-4 border-b border-ink-150">
          <DialogTitle className="pr-6 break-words">
            {plan.kind === "first_assign"
              ? `将「${user.name}」分配至「${plan.targetDepartmentName}」`
              : `将「${user.name}」从「${plan.fromDepartmentName}」调整至「${plan.targetDepartmentName}」？`}
          </DialogTitle>
          <DialogDescription>
            {plan.kind === "first_assign"
              ? "首次分配部门：检测到该用户名下存在未归属历史项目。"
              : "员工调岗或移出部门时，历史项目将保留在原部门，不会随人员变动迁移。"}
          </DialogDescription>
        </div>

        <div className="px-6 py-4 space-y-3">
          {plan.kind === "first_assign" ? (
            <label className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-ink-200 bg-ink-50 p-3 text-[13px] text-ink-800 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 accent-ink-900"
                checked={migrate}
                disabled={pending}
                onChange={(event) => setMigrate(event.target.checked)}
              />
              <span>
                <span className="font-medium text-ink-900">
                  同时将名下 {plan.unassignedProjectCount} 个「未归属」历史项目归入「{plan.targetDepartmentName}」
                </span>
                <span className="block text-[12px] text-ink-500 mt-1 leading-relaxed">
                  涵盖该用户名下未归属的活跃团队与私有项目；若取消勾选，这些历史项目将维持未归属，此后新建项目自动归属「{plan.targetDepartmentName}」。
                </span>
              </span>
            </label>
          ) : (
            <div className="rounded-[var(--radius-md)] border border-ink-200 bg-ink-50 px-3.5 py-3 text-[12.5px] text-ink-800 leading-relaxed space-y-1">
              {plan.assignedProjectCount > 0 ? (
                <p>
                  原部门「{plan.fromDepartmentName}」下现有{" "}
                  <strong className="font-semibold text-ink-950">{plan.assignedProjectCount} 个</strong>历史项目将继续留在「
                  {plan.fromDepartmentName}」，此后新建项目归属「{plan.targetDepartmentName}」。
                </p>
              ) : (
                <p>
                  该用户在原部门「{plan.fromDepartmentName}」下暂无活跃历史项目；此后新建项目将归属「
                  {plan.targetDepartmentName}」。
                </p>
              )}
              <p className="text-[11.5px] text-ink-500">
                原部门同事仍可查看原部门团队项目，该用户本人在「我的项目」中仍可查看自己创建的历史项目。
              </p>
            </div>
          )}

          {plan.extraVisibleDepartments.length > 0 && (
            <div className="rounded-[var(--radius-md)] border border-ink-200 border-l-2 border-l-[color:var(--color-warning)] bg-ink-50 px-3.5 py-3 text-[12.5px] text-ink-700 leading-relaxed space-y-1">
              <p>
                <strong className="font-medium text-ink-900">可见范围提醒：</strong>
                该用户还配置了额外可见部门：{extraNames}，可在「团队可见范围」中按需调整。
              </p>
              {plan.overlapsExtra && (
                <p className="text-[12px] text-ink-600">
                  {plan.willFallbackToOwnDept
                    ? `目标部门「${plan.targetDepartmentName}」正好在额外可见部门内，系统会自动去重；去重后不再有其他额外部门，可见范围将自动回退为「仅本部门」。`
                    : `目标部门「${plan.targetDepartmentName}」正好在额外可见部门内，系统会自动去重，并保留其余额外可见部门。`}
                </p>
              )}
            </div>
          )}

          <AccountNotice error>{error}</AccountNotice>
        </div>

        <div className="flex justify-end gap-2 px-6 py-3.5 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
          <Button variant="ghost" disabled={pending} onClick={close}>
            取消
          </Button>
          <Button onClick={confirm} disabled={pending}>
            {pending ? "保存中…" : plan.kind === "first_assign" ? "确认分配" : "确认调整"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
