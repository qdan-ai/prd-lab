"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { SelectPopoverOption } from "@/components/ui/select-popover";
import { useModalStack } from "@/components/modal-stack";
import {
  accountsApi,
  mutateKeys,
  type AccountUser,
  type AdminAccountUser,
  type ApiError,
} from "@/lib/api-client";
import { accountErrorMessage } from "@/lib/account-ui/feedback";
import { AccountNotice } from "./form-parts";
import { formatProfileTeamScope } from "./department-helpers";

const DEFAULT_ROLE_OPTIONS: readonly SelectPopoverOption[] = [
  { value: "admin", label: "管理员" },
  { value: "editor", label: "编辑者" },
];

const SOLE_ADMIN_ROLE_OPTIONS: readonly SelectPopoverOption[] = [
  { value: "admin", label: "管理员" },
  {
    value: "editor",
    label: "编辑者",
    disabled: true,
    disabledReason: "至少保留 1 位",
    title: "系统至少需保留 1 位管理员，无法降级最后一名管理员",
  },
];

const SHARED_EDITOR_ROLE_OPTIONS: readonly SelectPopoverOption[] = [
  {
    value: "admin",
    label: "管理员",
    disabled: true,
    disabledReason: "需先设个人密码",
    title: "该账号仍在使用团队共享密码，需先设置个人密码或由管理员重置密码后方可设为管理员",
  },
  { value: "editor", label: "编辑者" },
];

export function buildRoleSelectOptions(
  user: Pick<AccountUser, "role" | "passwordMode">,
  usableAdminCount: number,
): readonly SelectPopoverOption[] {
  const remainingUsableAfterDemote =
    user.role === "admin"
      ? user.passwordMode === "personal"
        ? usableAdminCount - 1
        : usableAdminCount
      : usableAdminCount;
  if (user.role === "admin" && remainingUsableAfterDemote < 1) {
    return SOLE_ADMIN_ROLE_OPTIONS;
  }
  if (user.role === "editor" && user.passwordMode === "shared") {
    return SHARED_EDITOR_ROLE_OPTIONS;
  }
  return DEFAULT_ROLE_OPTIONS;
}

export function isRoleTransitionAllowed(
  user: Pick<AccountUser, "role" | "passwordMode">,
  nextRole: "admin" | "editor",
  usableAdminCount: number,
): boolean {
  if (nextRole === user.role) return false;
  const options = buildRoleSelectOptions(user, usableAdminCount);
  const target = options.find((opt) => opt.value === nextRole);
  return Boolean(target && !target.disabled);
}

export function formatDemotedTeamScope(
  user: Pick<AccountUser, "teamViewScope" | "department" | "visibleDepartments">,
): string {
  const base = formatProfileTeamScope({ ...user, role: "editor" });
  if (base === "仅本部门") {
    return user.department
      ? `仅本部门（${user.department.name}）`
      : "仅本部门（当前未归属，仅可查看本人项目）";
  }
  if (user.department && base.startsWith("本部门 + ")) {
    return `本部门（${user.department.name}）+ ${base.slice("本部门 + ".length)}`;
  }
  return base;
}

export interface RoleChangeCopy {
  title: string;
  description: string;
  confirmLabel: string;
  confirmVariant: "primary" | "danger";
  demotedScope: string;
  remainingAdminNames: string;
}

export function getRoleChangeCopy({
  user,
  nextRole,
  isSelf,
  remainingAdmins,
}: {
  user: Pick<AccountUser, "name" | "teamViewScope" | "department" | "visibleDepartments">;
  nextRole: "admin" | "editor";
  isSelf: boolean;
  remainingAdmins: readonly Pick<AccountUser, "name">[];
}): RoleChangeCopy {
  const isPromote = nextRole === "admin";
  const isSelfDemote = isSelf && !isPromote;
  const demotedScope = formatDemotedTeamScope(user);
  const remainingAdminNames = remainingAdmins.map((admin) => admin.name).join("、");

  if (isPromote) {
    return {
      title: `将「${user.name}」设为站点管理员？`,
      description: "站点管理员可管理全站账号与部门，请确认已核实对方身份。",
      confirmLabel: "确认设为管理员",
      confirmVariant: "primary",
      demotedScope,
      remainingAdminNames,
    };
  }

  if (isSelfDemote) {
    return {
      title: "确定将自己调整为编辑者？",
      description: "此操作将立即撤销你本人的站点管理权限。",
      confirmLabel: "确认将自己降为编辑者",
      confirmVariant: "danger",
      demotedScope,
      remainingAdminNames,
    };
  }

  return {
    title: `将「${user.name}」调整为编辑者？`,
    description: "撤销站点管理员权限后，该账号将恢复为普通编辑者角色。",
    confirmLabel: "确认降为编辑者",
    confirmVariant: "primary",
    demotedScope,
    remainingAdminNames,
  };
}

export function RoleChangeDialog({
  user,
  nextRole,
  isSelf,
  remainingAdmins,
  onClose,
  returnFocus,
}: {
  user: AdminAccountUser;
  nextRole: "admin" | "editor";
  isSelf: boolean;
  remainingAdmins: readonly Pick<AdminAccountUser, "id" | "name">[];
  onClose: () => void;
  returnFocus: () => void;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const navigatingAway = useRef(false);
  const [error, setError] = useState("");
  const [lostAdminAccess, setLostAdminAccess] = useState(false);

  const isPromote = nextRole === "admin";
  const isSelfDemote = isSelf && !isPromote;
  const copy = getRoleChangeCopy({ user, nextRole, isSelf, remainingAdmins });

  const close = () => {
    if (!busy.current) onClose();
  };
  useModalStack(true, () => {
    close();
    return true;
  });

  function leaveToWorkbench() {
    navigatingAway.current = true;
    onClose();
    router.replace("/projects");
  }

  async function confirm() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      if (isSelfDemote) {
        await accountsApi.setUserRole(
          user.id,
          { role: "editor" },
          { skipAdminListMutate: true },
        );
        toast.success("已将当前账号调整为编辑者，正在返回工作台");
        navigatingAway.current = true;
        busy.current = false;
        onClose();
        router.replace("/projects");
        return;
      }

      const result = await accountsApi.setUserRole(user.id, { role: nextRole });
      if (result.unchanged) {
        toast.success(
          isPromote
            ? `「${user.name}」已是站点管理员`
            : `「${user.name}」已是编辑者`,
        );
      } else if (isPromote) {
        toast.success(`已将「${user.name}」设为站点管理员（可见范围已自动切为全部部门）`);
      } else {
        const restoredScope = formatDemotedTeamScope(result.user);
        toast.success(`已将「${user.name}」调整为编辑者（可见范围已恢复为「${restoredScope}」）`);
      }
      busy.current = false;
      onClose();
    } catch (err) {
      const apiErr = err as Partial<ApiError> | null;
      const code = apiErr?.error_code;
      const message = apiErr?.message;

      if (code === "not_admin") {
        setError("当前账号已失去管理员权限，无法继续修改角色，请返回工作台。");
        setLostAdminAccess(true);
        mutateKeys(["/api/v1/me"]);
      } else {
        setError(accountErrorMessage(err));
        if (
          code === "cannot_demote_last_admin" ||
          code === "not_found" ||
          message === "admin_requires_personal_password"
        ) {
          mutateKeys(["/api/v1/admin/users"]);
        }
      }
      busy.current = false;
      setPending(false);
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
        data-testid="role-change-dialog"
        className="w-[500px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-32px)] overflow-y-auto p-0 flex flex-col"
        showClose={!pending}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!navigatingAway.current) {
            returnFocus();
          }
        }}
      >
        <div className="px-6 pt-5 pb-4 border-b border-ink-150">
          <DialogTitle className="pr-6 break-words">{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </div>

        <div className="px-6 py-4 space-y-3">
          {isPromote ? (
            <>
              <div className="rounded-[var(--radius-md)] border border-ink-200 bg-ink-50 px-3.5 py-3 text-[12.5px] text-ink-700 leading-relaxed space-y-1.5">
                <p className="font-semibold text-ink-950">变更后的权限影响：</p>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    获得用户管理、部门管理、配置他人团队可见范围、调整角色、重置他人密码，以及将他人团队项目调整为私有的权限；
                  </li>
                  <li>
                    团队项目可见范围将自动生效为{" "}
                    <strong className="font-semibold text-ink-950">全部部门（管理员默认）</strong>
                    （原有编辑者范围「{copy.demotedScope}」会完整保留，日后降回编辑者时自动恢复）；
                  </li>
                  <li>
                    不授予他人私有项目查看权，也不替代仓库 / 协同项目内的成员角色。
                  </li>
                </ul>
              </div>
              <p className="text-[11.5px] text-ink-500 leading-relaxed">
                权限立即生效，不会强制该用户退出当前登录会话。
              </p>
            </>
          ) : (
            <>
              {isSelfDemote ? (
                <div
                  data-testid="role-self-demote-warning"
                  className="rounded-[var(--radius-md)] border border-[color:var(--color-danger)]/25 border-l-[3px] border-l-[color:var(--color-danger)] bg-[color:var(--color-danger-bg)] px-3.5 py-3 text-[12.5px] text-[color:var(--color-danger)] leading-relaxed"
                >
                  <strong className="font-semibold">自降权限提醒：</strong>
                  确认后将立即退出「用户管理」并返回工作台；如需恢复管理员权限，须由其他管理员操作
                  {copy.remainingAdminNames ? (
                    <>
                      （当前剩余管理员：
                      <strong className="font-semibold">{copy.remainingAdminNames}</strong>）。
                    </>
                  ) : (
                    "。"
                  )}
                </div>
              ) : null}

              <div
                data-testid="role-demoted-scope"
                className="rounded-[var(--radius-md)] border border-ink-200 border-l-[3px] border-l-ink-900 bg-white px-3.5 py-3 text-[12.5px] text-ink-700 leading-relaxed"
              >
                <div className="font-semibold text-ink-950">降级后的团队项目可见范围：</div>
                <div className="mt-1.5 inline-block rounded-[var(--radius-sm)] bg-ink-100 px-2 py-0.5 font-semibold text-ink-950">
                  {copy.demotedScope}
                </div>
                <p className="mt-1.5 text-[11.5px] text-ink-500 leading-relaxed">
                  保留其原有的编辑者范围配置（初始管理员默认为「仅本部门」），降级后可随时在表格「团队可见范围」列中单独调整。
                </p>
              </div>

              <div className="rounded-[var(--radius-md)] border border-ink-200 bg-ink-50 px-3.5 py-3 text-[12.5px] text-ink-700 leading-relaxed space-y-1.5">
                <p className="font-semibold text-ink-950">将立即失去以下站点权限：</p>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    访问 <code className="font-mono text-[11.5px] text-ink-800">/admin/users</code>
                    、管理部门、配置他人可见范围、调整角色及重置他人密码；
                  </li>
                  <li>
                    将他人团队项目调整为私有；已打开的外部门项目预览会话将在下一次内容请求时实时失效。
                  </li>
                </ul>
              </div>

              <p className="text-[11.5px] text-ink-500 leading-relaxed">
                不影响该用户已创建的项目、协作成员身份与 API Token，不会强制退出登录。
              </p>
            </>
          )}

          <AccountNotice error>{error}</AccountNotice>
        </div>

        <div className="flex justify-end gap-2 px-6 py-3.5 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
          {lostAdminAccess ? (
            <>
              <Button variant="ghost" disabled={pending} onClick={close}>
                关闭
              </Button>
              <Button variant="primary" onClick={leaveToWorkbench}>
                返回工作台
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={pending} onClick={close}>
                取消
              </Button>
              <Button
                variant={copy.confirmVariant}
                disabled={pending}
                onClick={confirm}
                data-testid="role-change-confirm"
              >
                {pending ? "保存中…" : copy.confirmLabel}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
