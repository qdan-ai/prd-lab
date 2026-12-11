"use client";

import useSWR from "swr";
import { accountsApi, type AccountProfile } from "@/lib/api-client";
import { useRouter } from "next/navigation";
import { KeyRound, LogOut, User, Users } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

interface UserMenuProps {
  userName: string;
  onLogout: () => void;
}

export function formatUserScopeNote(
  me: Pick<AccountProfile, "role" | "teamViewScope" | "department" | "visibleDepartments">,
): string | null {
  if (me.role === "admin" || me.teamViewScope === "all") {
    return "可见全部部门";
  }
  if (me.teamViewScope === "custom") {
    const ids = new Set<string>();
    if (me.department?.id) ids.add(me.department.id);
    for (const d of me.visibleDepartments) ids.add(d.id);
    if (ids.size > 0) {
      return `可见 ${ids.size} 个部门`;
    }
  }
  return null;
}

/**
 * 用户头像下拉菜单（首字母 avatar）
 */
export function UserMenu({ userName: fallbackName, onLogout }: UserMenuProps) {
  const { data: me, error } = useSWR("/api/v1/me", accountsApi.me, { shouldRetryOnError: false });
  const userName = me?.name ?? fallbackName;
  const initial = userName.trim().charAt(0).toUpperCase() || "?";
  const router = useRouter();

  const hasProfileMeta = Boolean(me && !error);
  const deptLabel = me?.department?.name ?? "未归属";
  const isUnassigned = hasProfileMeta && me!.department === null;
  const scopeNote = hasProfileMeta ? formatUserScopeNote(me!) : null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "h-7 px-1.5 inline-flex items-center gap-1.5 rounded-[var(--radius-sm)]",
            "hover:bg-ink-100 transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-900 focus-visible:ring-offset-1 focus-visible:ring-offset-white",
          )}
          aria-label={`当前用户 ${userName}`}
          title={userName}
        >
          <div className="w-5 h-5 rounded-full bg-ink-900 text-ink-50 text-[10px] font-medium flex items-center justify-center select-none">
            {initial}
          </div>
          <span className="hidden sm:inline text-[12px] text-ink-700 max-w-[120px] truncate">
            {userName}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[208px] max-w-[260px]">
        <div className="px-2 py-1.5 select-none">
          <div className="text-[11px] text-ink-500">已登入</div>
          <div className="text-[13px] font-medium text-ink-900 truncate">{userName}</div>
          {hasProfileMeta ? (
            <div className="mt-1.5 flex items-center gap-1.5 flex-wrap" data-testid="user-menu-dept-meta">
              <span
                className="inline-flex items-center gap-1 text-[10.5px] leading-4 px-1.5 py-0.5 rounded-[var(--radius-sm)] border bg-ink-100 text-ink-700 border-ink-200 max-w-[160px] truncate"
                title={deptLabel}
                data-testid="user-menu-department-badge"
              >
                {isUnassigned ? (
                  <span
                    aria-hidden
                    className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0"
                  />
                ) : null}
                <span className="truncate">{deptLabel}</span>
              </span>
              {scopeNote ? (
                <span
                  className="text-[10.5px] text-[color:var(--color-accent)] truncate"
                  data-testid="user-menu-scope-note"
                >
                  {scopeNote}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => router.push("/settings/profile")} className="gap-2">
          <User size={12} strokeWidth={2.25} />
          <span>个人资料</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          className="gap-2"
          data-testid="user-menu-settings"
          onSelect={() => router.push("/settings/tokens")}
        >
          <KeyRound size={12} strokeWidth={2.25} />
          <span>接入 AI 工具</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {me?.role === "admin" && !error && <DropdownMenuItem onSelect={() => router.push("/admin/users")} className="gap-2">
          <Users size={12} strokeWidth={2.25} />
          <span>用户管理</span>
        </DropdownMenuItem>}
        <DropdownMenuItem onSelect={onLogout} destructive className="gap-2">
          <LogOut size={12} strokeWidth={2.25} />
          <span>登出</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
