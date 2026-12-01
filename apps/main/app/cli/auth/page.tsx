import os from "node:os";
import { redirect } from "next/navigation";
import { Cpu, Lock, Plug, ShieldCheck } from "lucide-react";
import { getSession } from "@/lib/api/auth-guard";
import { createAccountToken } from "@/lib/auth/account-tokens";
import { cliApprovalFailure } from "@/lib/account-ui/cli-approval";
import { ApprovalForm } from "./approval-form";
import { appNameOf, tokenNameOf } from "./client-name";

/**
 * /cli/auth —— CLI OAuth 授权页
 *
 * 流程：
 * 1. CLI 启本地 :8765±10 + 浏览器打开 /cli/auth?cb=http://127.0.0.1:<port>/callback&state=<nonce>
 * 2. SSR 校 cb（host whitelist 127.0.0.1 / localhost）+ state 必填
 * 3. 未登入 redirect /login?callbackUrl=/cli/auth?...
 * 4. 已登入 渲染卡片 + 授权按钮（server action）
 * 5. server action：建 api_token + 302 to <cb>?token=<plain>&state=<state>
 *
 * 工具接入（G-canvas、PM Studio 等）另带 `app=<工具名>`：页面按工具显示，令牌名 `<工具名> on <client>`；
 * 不带 app 时页面与令牌名保持 prd 命令行原样（见 client-name.ts）。
 */

type SearchParams = Promise<{ cb?: string; state?: string; client?: string; app?: string }>;

function validateCallback(cbRaw: string | undefined): URL | null {
  if (!cbRaw) return null;
  let url: URL;
  try {
    url = new URL(cbRaw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return null;
  return url;
}

export default async function CliAuthPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const cb = validateCallback(params.cb);
  const state = params.state?.trim();

  if (!cb || !state) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-ink-50 px-4">
        <div className="w-full max-w-[420px] bg-white border border-ink-200 rounded-[var(--radius-lg)] p-6 shadow-[var(--shadow-sm)]">
          <h1 className="text-[16px] font-semibold text-ink-900 mb-2">参数无效</h1>
          <p className="text-[13px] text-ink-600">
            CLI 授权链接必须含合法的 <code className="font-mono text-[12px]">cb</code>{" "}
            (127.0.0.1 / localhost) 与 <code className="font-mono text-[12px]">state</code> 参数。
          </p>
          <p className="text-[12px] text-ink-500 mt-3">
            请回终端重新跑 <code className="font-mono">prd login</code>。
          </p>
        </div>
      </main>
    );
  }

  const app = appNameOf(params.app);
  const back = `/cli/auth?cb=${encodeURIComponent(cb.toString())}&state=${encodeURIComponent(state)}${params.client ? `&client=${encodeURIComponent(params.client)}` : ""}${app ? `&app=${encodeURIComponent(app)}` : ""}`;
  const login = `/login?reauth=1&callbackUrl=${encodeURIComponent(back)}`;
  const session = await getSession();
  if (!session) redirect(login);

  // CLI 端传 ?client=<os.hostname()>；缺省回退到 server hostname（旧 CLI 兼容）
  const tokenName = tokenNameOf(app, params.client, os.hostname());
  const userId = session.userId;
  const userName = session.userName;

  async function approve() {
    "use server";
    let plainToken: string;
    try {
      // The displayed identity is only a consent constraint, never an authentication credential.
      const current = await getSession();
      if (!current) return { message: "登录已失效，请重新登录后授权。", login };
      if (current.userId !== userId) return { message: "登录账号已变更，请重新打开授权页并确认身份。", reopen: back };
      plainToken = (await createAccountToken(current, tokenName)).plainToken;
    } catch (error) {
      return cliApprovalFailure(error, back, login);
    }
    const target = new URL(cb!.toString());
    target.searchParams.set("token", plainToken);
    target.searchParams.set("state", state!);
    redirect(target.toString());
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-ink-50 px-4">
      <div className="w-full max-w-[440px]">
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-[var(--radius-md)] bg-ink-900 text-ink-50 mb-3 shadow-[var(--shadow-sm)]">
            {app ? <Plug size={20} strokeWidth={2.25} /> : <Cpu size={20} strokeWidth={2.25} />}
          </div>
          <h1 className="text-[20px] font-semibold tracking-tight text-ink-900">{app ? `授权「${app}」访问 PRD-Lab` : "授权 CLI 访问"}</h1>
          <p className="text-[13px] text-ink-500 mt-1">
            登入身份：<span className="font-medium text-ink-700">{userName}</span>
          </p>
        </div>

        <div className="bg-white border border-ink-200 rounded-[var(--radius-lg)] shadow-[var(--shadow-sm)] p-5">
          <div className="text-[13px] text-ink-700 leading-relaxed mb-4">
            <p className="mb-2">
              即将创建 API token：<span className="font-medium">{tokenName}</span>
            </p>
            <p className="text-ink-500 text-[12px]">
              回调地址：
              <code className="font-mono text-[11px] bg-ink-100 px-1.5 py-0.5 rounded ml-1">
                {cb.toString()}
              </code>
            </p>
          </div>

          <div className="text-[12px] text-[color:var(--color-warning)] bg-[color:var(--color-warning-bg)] rounded-[var(--radius-sm)] px-3 py-2 mb-4 leading-relaxed">
            {app ? (
              <>授权后，「{app}」将获得与你账户相同的权限。只在你刚刚从「{app}」发起登录时点击；不是你发起的，请直接关闭本页。</>
            ) : (
              <>
                授予 token 等同于您的账户权限。仅在受信终端运行 <code className="font-mono">prd login</code>
                时点击授权。
              </>
            )}
          </div>

          <ApprovalForm action={approve} submitLabel={app ? `授权并返回「${app}」` : "授权并返回 CLI"} />

          <div className="flex items-center gap-3 text-[11px] text-ink-500 mt-4 pt-4 border-t border-ink-150">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck size={11} strokeWidth={2.25} className="text-ink-400" />
              {app ? "token 只发往上方回调地址" : "token 落盘 ~/.prdrc (0600)"}
            </span>
            <span className="text-ink-300">·</span>
            <span className="inline-flex items-center gap-1">
              <Lock size={11} strokeWidth={2.25} className="text-ink-400" />
              {app ? "可在「设置 → 令牌」撤销" : "可在 prd auth list/revoke 管理"}
            </span>
          </div>
        </div>
      </div>
    </main>
  );
}
