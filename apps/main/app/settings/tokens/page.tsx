import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { ShieldAlert } from "lucide-react";
import { db, users } from "@prd-lab/core";
import { auth, signOut } from "@/auth";
import { CommandSwitcher } from "@/components/command-switcher";
import { GlobalHotkeys } from "@/components/global-hotkeys";
import { ProjectsHeader } from "@/components/layout/projects-header";
import { personalPasswordUrl } from "@/lib/account-ui/personal-password";
import { headersOrigin } from "@/lib/api/request-origin";
import { getSkillMetadata } from "@/lib/skill-bundle";
import { TokenManager } from "./token-manager";
import { QuickstartGuide } from "./quickstart-guide";
import { SkillDownloadCard } from "./skill-download-card";

/**
 * /settings/tokens —— AI 接入引导（一站式 Skill + MCP）与 API token 管理
 *
 * 信息架构（面向 PM，零源码依赖，从上到下顺读）：
 *   1. 个人密码提醒（仅共享密码账号可见）
 *   2. 一站式 Skill 下载与 7 款 Agent 安装卡片（内置单文件 CLI + MCP）
 *   3. 3 步上手指南（前置 → 授权 → 一句话发版/协作/对比）
 *   4. Token 管理（折叠进阶：自动化脚本场景手动签发）
 */
export default async function TokensSettingsPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login?callbackUrl=/settings/tokens");

  async function logout() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }

  const [meta, hdrs, userRows] = await Promise.all([
    getSkillMetadata().catch(() => ({ skillVersion: "2.0.0", cliVersion: "2.0.0", hasCliBundle: true })),
    headers(),
    db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, session.user.id))
      .limit(1),
  ]);

  const userName = session.user.name ?? "未命名";
  const origin = headersOrigin(hdrs) ?? "";
  const needsPersonalPassword = (userRows[0]?.passwordHash ?? null) === null;
  const setPasswordHref = personalPasswordUrl("/settings/tokens");

  return (
    <div className="min-h-screen bg-ink-50">
      <ProjectsHeader userName={userName} logoutAction={logout} />
      <main className="max-w-[780px] mx-auto px-6 py-10">
        <div className="mb-6">
          <h1 className="text-[22px] font-semibold tracking-tight text-ink-900">接入 AI 工具</h1>
          <p className="text-[13px] text-ink-500 mt-1 leading-relaxed">
            下载一站式 Skill（内置零依赖 CLI 与 MCP），无需克隆仓库或编译。装进你的 Agent，一句话即可上传方案、自动补齐版本描述与项目索引、拿到分享链接。
          </p>
        </div>

        {needsPersonalPassword ? (
          <div
            className="mb-5 flex items-start gap-2.5 bg-white border border-ink-300 rounded-[var(--radius-lg)] px-4 py-3 text-[12px] text-ink-700 leading-relaxed"
            data-testid="personal-password-notice"
          >
            <ShieldAlert size={15} strokeWidth={2.25} className="text-ink-700 flex-shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <strong className="text-ink-900">当前使用团队共享密码登录</strong>：首次 AI 终端授权与新建协同项目需要先设置个人密码。
              <Link
                href={setPasswordHref}
                className="ml-2 text-ink-900 font-medium underline underline-offset-2 hover:text-ink-700"
              >
                去设置个人密码 →
              </Link>
            </div>
          </div>
        ) : null}

        <SkillDownloadCard
          skillVersion={meta.skillVersion}
          cliVersion={meta.cliVersion}
          origin={origin}
        />

        <QuickstartGuide
          origin={origin}
          needsPersonalPassword={needsPersonalPassword}
          setPasswordHref={setPasswordHref}
        />

        <details className="group mt-6 bg-white border border-ink-200 rounded-[var(--radius-lg)] shadow-[var(--shadow-sm)] overflow-hidden">
          <summary className="cursor-pointer list-none px-5 py-4 flex items-start gap-3 hover:bg-ink-50 transition-colors">
            <div className="flex-1 min-w-0">
              <h2 className="text-[15px] font-medium text-ink-900">API Tokens（自动化脚本用）</h2>
              <p className="text-[12px] text-ink-500 mt-1 leading-relaxed">
                token 是命令行与 MCP 调本站时用的「通行证」。
                <strong className="text-ink-700">正常用 AI 接入不用碰这里</strong>——
                首次对话按 Agent 引导点浏览器授权会自动生成。仅在 CI / 自动化脚本场景需要手动签发。点击展开。
              </p>
            </div>
            <span
              aria-hidden
              className="flex-shrink-0 mt-1 text-ink-400 text-[18px] leading-none transition-transform group-open:rotate-90"
            >
              ›
            </span>
          </summary>
          <div className="px-5 pb-5 pt-1 border-t border-ink-150">
            <p className="text-[11px] text-[color:var(--color-danger)] mt-3 mb-4 leading-relaxed">
              ⚠ token 等同你的账户权限。请勿提交到 Git / 群聊；泄漏后立刻在下方撤销重建。
            </p>
            <TokenManager />
          </div>
        </details>
      </main>
      <CommandSwitcher />
      <GlobalHotkeys />
    </div>
  );
}
