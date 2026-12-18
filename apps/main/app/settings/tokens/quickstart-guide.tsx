"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, ChevronRight, Sparkles, Terminal } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 面向 PM 的「3 步零源码上手指南」：
 *   前置（Node 20+ / Git / 个人密码）→ Step 1 装 Skill → Step 2 首次浏览器授权 → Step 3 一句话发版与协作。
 */
export function QuickstartGuide({
  origin,
  needsPersonalPassword,
  setPasswordHref,
}: {
  origin: string;
  needsPersonalPassword: boolean;
  setPasswordHref: string;
}) {
  const displayOrigin = origin || "https://your-prd-lab.example.com";

  return (
    <section className="mt-6 bg-white border border-ink-200 rounded-[var(--radius-lg)] p-5">
      <header className="mb-4">
        <h2 className="text-[15px] font-medium text-ink-900 flex items-center gap-1.5">
          <Sparkles size={14} strokeWidth={2.25} className="text-ink-700" />
          3 步上手：装完 Skill 就能指挥 Agent
        </h2>
        <p className="text-[12px] text-ink-500 mt-1 leading-relaxed">
          无需克隆 PRD-Lab 源码，也无需安装 pnpm。只需确认下面三项环境条件：
        </p>
      </header>

      <ul className="mb-4 bg-ink-50 border border-ink-200 rounded-[var(--radius-md)] p-3 space-y-1.5">
        <Prereq label="本机装有 Node 20+">
          终端跑 <Code>node -v</Code> 验证。没装的话到{" "}
          <a
            href="https://nodejs.org/"
            target="_blank"
            rel="noreferrer"
            className="text-ink-900 underline underline-offset-2 hover:text-ink-700"
          >
            nodejs.org
          </a>{" "}
          下载 LTS 版本一路下一步即可。
        </Prereq>
        <Prereq label="协同项目需装有 Git">
          终端跑 <Code>git --version</Code> 验证（macOS 会自动引导装 Command Line Tools；Windows 装{" "}
          <a
            href="https://git-scm.com/downloads"
            target="_blank"
            rel="noreferrer"
            className="text-ink-900 underline underline-offset-2 hover:text-ink-700"
          >
            Git for Windows
          </a>
          ）。
        </Prereq>
        <Prereq label="账号已设置个人密码">
          {needsPersonalPassword ? (
            <>
              你当前是共享密码登录，
              <Link
                href={setPasswordHref}
                className="text-ink-900 font-medium underline underline-offset-2 hover:text-ink-700"
              >
                点此先设置个人密码
              </Link>
              （否则授权页会拦截）。
            </>
          ) : (
            <>已就绪，可通过浏览器一键授权签发个人 Token。</>
          )}
        </Prereq>
      </ul>

      <ol className="space-y-3">
        <Step
          n={1}
          title="下载并解压 Skill 到你的 Agent 目录"
          summary="1 行命令，内置 CLI + MCP + 本站配置"
          body={
            <>
              <p className="text-[12px] text-ink-600 leading-relaxed mb-2">
                点击{" "}
                <a
                  href="#skill-download"
                  className="text-ink-900 underline underline-offset-2 hover:text-ink-700"
                >
                  上方「下载一站式 Skill」卡片
                </a>
                的<strong className="text-ink-900">「下载 Skill」</strong>，选中你日常使用的工具（Claude Code / Cursor / Codex / Antigravity / Trae / OpenCode / WorkBuddy），复制并执行解压命令。
              </p>
              <Tip>
                下载的 zip 里已自动包含零依赖单文件 <Code>scripts/prd.cjs</Code> 和指向本站的{" "}
                <Code>config.json</Code>，<strong>不需要</strong>再单独安装 CLI。
              </Tip>
            </>
          }
        />

        <Step
          n={2}
          title="首次对话自动完成浏览器授权"
          summary="浏览器点一下「授权」，Token 自动写入本机"
          body={
            <>
              <p className="text-[12px] text-ink-600 leading-relaxed mb-2">
                打开你的 Agent 进入方案目录，直接说一句「把这个方案上传到 PRD-Lab」。首次使用时 Agent 会先自检登录态，发现未登录会拉起（或给你）授权链接，在浏览器核对姓名后点{" "}
                <strong className="text-ink-900">「授权并返回」</strong> 即可完成，Token 安全落在{" "}
                <Code>~/.prdrc</Code>（权限 0600，绝不进入项目目录）。
              </p>
              <Tip>
                如果 Agent 处于受限沙箱无法启动本机回调，把 Agent 给你的那行{" "}
                <Code>login --endpoint {displayOrigin}</Code> 命令粘贴到本机终端执行一次即可，之后全程自动复用。
              </Tip>
            </>
          }
        />

        <Step
          n={3}
          title="一句话指挥上传、协同定稿与查变化"
          summary="默认建协同项目 · 自动补索引与版本描述 · 默认给分享链接"
          body={
            <>
              <p className="text-[12px] text-ink-600 leading-relaxed mb-2">
                你可以直接用自然语言跟 Agent 说：
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
                <PromptCard text="把这个目录的方案上传到 PRD-Lab，新建项目叫「会员积分商城」" />
                <PromptCard text="我刚改了规则和原型，再推一版上去并同步更新版本描述" />
                <PromptCard text="给这个项目的分享链接原地加个 6 位随机密码" />
                <PromptCard text="拉取这个项目的最新正式需求，对比 V1.0 和 V1.1 业务改了啥" />
              </div>
              <p className="text-[12px] text-ink-600 leading-relaxed mb-1.5">
                上传完成后 Agent 会自动补齐根目录 <Code>AGENTS.md</Code> 项目索引、更新当前草稿版本描述，并默认生成或复用访客分享链接（普通成员无权建分享时自动降级返回在线预览链接）：
              </p>
              <div className="relative pl-7 px-3 py-2 bg-[color:var(--color-success-bg)] border border-[color:var(--color-success)]/30 rounded text-[11px] font-mono leading-relaxed text-ink-800 whitespace-pre-wrap">
                <Check
                  size={13}
                  strokeWidth={2.75}
                  className="absolute left-2.5 top-2.5 text-[color:var(--color-success)]"
                />
                {`已上传到协同项目「会员积分商城」· V1.0「初版方案」（草稿）

  项目页：${displayOrigin}/projects/<projectId>
  分享链接：${displayOrigin}/share/abc123?version=<versionId>
  索引检查：通过（已自动生成 AGENTS.md）
  版本描述：
    - 【新增】积分兑换主流程与订单页原型

（分享链接默认无密码，需要加密码或改密码直接跟我说，链接地址不变。）`}
              </div>
              <Tip>
                <strong>装完没触发 Skill？</strong> 核对两项：(1) 解压后实际文件是{" "}
                <Code>.../prd-publish/SKILL.md</Code>，不要多套一层目录；(2) 首次新建 skills 目录后重启对应 Agent 工具，或者顺手把上方可选面板里的 MCP 配置挂上。
              </Tip>
            </>
          }
        />
      </ol>
    </section>
  );
}

// ---------------- 子组件 ----------------

function Step({
  n,
  title,
  summary,
  body,
}: {
  n: number;
  title: string;
  summary: string;
  body: React.ReactNode;
}) {
  const [open, setOpen] = useState(n === 1);
  return (
    <li className="border border-ink-200 rounded-[var(--radius-md)] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2.5 text-left bg-white hover:bg-ink-50 transition-colors"
        aria-expanded={open}
      >
        <span
          className={cn(
            "w-5 h-5 rounded-full text-[11px] font-semibold flex items-center justify-center flex-shrink-0",
            open ? "bg-ink-900 text-ink-50" : "bg-ink-100 text-ink-700",
          )}
        >
          {n}
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium text-ink-900">{title}</div>
          <div className="text-[11px] text-ink-500 mt-0.5">{summary}</div>
        </div>
        {open ? (
          <ChevronDown size={14} strokeWidth={2.25} className="text-ink-400" />
        ) : (
          <ChevronRight size={14} strokeWidth={2.25} className="text-ink-400" />
        )}
      </button>
      {open ? <div className="px-3 pb-3 pt-1 bg-ink-50/40">{body}</div> : null}
    </li>
  );
}

function PromptCard({ text }: { text: string }) {
  return (
    <div className="bg-ink-50 border border-ink-200 rounded-[var(--radius-sm)] px-3 py-2 text-[12px] text-ink-800 leading-relaxed">
      “{text}”
    </div>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="font-mono text-[11px] bg-ink-100 px-1 py-px rounded text-ink-800">
      {children}
    </code>
  );
}

function Tip({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-1.5 mt-2 text-[11px] text-ink-600 leading-relaxed bg-ink-100/60 border border-ink-200 rounded-[var(--radius-sm)] px-2.5 py-1.5">
      <Terminal size={11} strokeWidth={2.5} className="text-ink-500 flex-shrink-0 mt-px" />
      <span>{children}</span>
    </div>
  );
}

function Prereq({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-[12px] leading-relaxed">
      <span
        aria-hidden
        className="flex-shrink-0 mt-0.5 w-3.5 h-3.5 rounded-sm border border-ink-300 bg-white"
      />
      <div className="flex-1 min-w-0">
        <strong className="text-ink-900 font-medium">{label}</strong>
        <span className="text-ink-600"> — {children}</span>
      </div>
    </li>
  );
}
