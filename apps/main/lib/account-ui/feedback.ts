import type { ApiError } from "@/lib/api-client";

const ACCOUNT_ERROR_LABELS: Record<string, string> = {
  name_taken: "该姓名已被使用，请换一个姓名",
  email_taken: "该邮箱已被使用，请换一个邮箱",
  invalid_name: "姓名需为 1–64 个字符，且不能包含 @",
  invalid_email: "请输入有效的邮箱地址",
  invalid_password: "密码至少 6 个字符，且 UTF-8 长度不超过 72 字节",
  password_mismatch: "两次输入的密码不一致",
  current_password_invalid: "当前密码不正确",
  current_password_required: "请输入当前密码",
  unauthorized: "登录已失效，请重新登录",
  not_admin: "当前账号没有用户管理权限",
  cannot_demote_last_admin: "系统至少需保留一名管理员，无法降级最后一名管理员",
  admin_requires_personal_password: "该账号仍在使用团队共享密码，需先设置个人密码或由管理员重置密码后方可设为管理员",
  invalid_role: "角色参数无效，请刷新页面后重试",
  not_found: "该账号已不存在，请刷新列表",
  cannot_reset_self: "请在个人资料中修改自己的密码",
  authentication_unavailable: "账户服务暂时不可用（503），请稍后重试",
  department_not_found: "部门不存在或已被删除",
  department_name_taken: "该部门名称已存在",
  department_has_members: "该部门下仍有活跃成员，请先将其移出后再删除",
  department_has_projects: "该部门下仍有活跃历史项目，暂不可删除",
  user_already_assigned: "该用户已被其他管理员分配了部门，请刷新页面后重试",
  invalid_department_name: "部门名称需为 1–64 个字符，且不能包含控制或不可见字符",
  reserved_department_name: "「未归属」为系统保留名称，不能作为部门名",
  invalid_department_id: "所选部门无效，请刷新页面后重试",
  admin_scope_fixed: "站点管理员固定拥有全部部门可见权，不可调整",
  custom_requires_extra_department: "请至少勾选一个除当前所属部门外的额外部门",
};

function detailSubcode(details: Record<string, unknown> | undefined): string {
  if (!details) return "";
  for (const key of ["subcode", "code", "reason"] as const) {
    const value = details[key];
    if (typeof value === "string" && value) return value;
  }
  return "";
}

export function accountErrorMessage(error: unknown): string {
  const e = error as Partial<ApiError> | null;
  const subcode = detailSubcode(e?.details);
  return (
    ACCOUNT_ERROR_LABELS[e?.message ?? ""] ??
    ACCOUNT_ERROR_LABELS[subcode] ??
    ACCOUNT_ERROR_LABELS[e?.error_code ?? ""] ??
    "操作未完成，请检查网络后重试；如已提交，请先刷新确认结果"
  );
}

export function personalPasswordError(password: string, confirmation: string): string | null {
  if ([...password].length < 6 || new TextEncoder().encode(password).length > 72) return accountErrorMessage({ message: "invalid_password" });
  if (password !== confirmation) return accountErrorMessage({ message: "password_mismatch" });
  return null;
}
