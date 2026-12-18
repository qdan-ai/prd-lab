"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Bot, Check, Copy, Download, Plug } from "lucide-react";
import { cn } from "@/lib/utils";

type OsKind = "unix" | "windows";

interface AgentTarget {
  id: string;
  label: string;
  unixDir: string;
  winRelDir: string;
  verifyHint: string;
}

const AGENTS: AgentTarget[] = [
  {
    id: "claude",
    label: "Claude Code",
    unixDir: "~/.claude/skills",
    winRelDir: ".claude\\skills",
    verifyHint: "首次新建目录需完全退出并重启 Claude Code，开新对话输入 /prd-publish 或直接说「上传到 PRD-Lab」。",
  },
  {
    id: "cursor",
    label: "Cursor",
    unixDir: "~/.cursor/skills",
    winRelDir: ".cursor\\skills",
    verifyHint: "解压后重开 Agent 对话即可自动识别；也可放到单个项目的 .cursor/skills/ 目录下。",
  },
  {
    id: "codex",
    label: "Codex",
    unixDir: "~/.codex/skills",
    winRelDir: ".codex\\skills",
    verifyHint: "重开对话后输入 $prd-publish 或直接用自然语言指挥上传与对比。",
  },
  {
    id: "antigravity",
    label: "Antigravity",
    unixDir: "~/.gemini/config/skills",
    winRelDir: ".gemini\\config\\skills",
    verifyHint: "解压后新开对话自动按需加载；团队项目级共享可放在仓库根目录 .agents/skills/。",
  },
  {
    id: "trae",
    label: "Trae",
    unixDir: "~/.trae/skills",
    winRelDir: ".trae\\skills",
    verifyHint: "解压后新开对话即可自动发现；项目级可放 .trae/skills/。",
  },
  {
    id: "opencode",
    label: "OpenCode",
    unixDir: "~/.config/opencode/skills",
    winRelDir: ".config\\opencode\\skills",
    verifyHint: "解压后新开会话生效（OpenCode 亦兼容 ~/.claude/skills 与 ~/.agents/skills）。",
  },
  {
    id: "workbuddy",
    label: "WorkBuddy",
    unixDir: "~/.workbuddy/skills",
    winRelDir: ".workbuddy\\skills",
    verifyHint: "解压后重启 WorkBuddy，在新会话中直接说「把这个方案上传到 PRD-Lab」。",
  },
];

function buildInstallCmd(agent: AgentTarget, os: OsKind): string {
  if (os === "unix") {
    return `mkdir -p ${agent.unixDir} && unzip -o prd-publish-skill.zip -d ${agent.unixDir}/`;
  }
  return `$d = Join-Path $env:USERPROFILE '${agent.winRelDir}'; New-Item -ItemType Directory -Force -Path $d | Out-Null; Expand-Archive -Force -Path '.\\prd-publish-skill.zip' -DestinationPath $d`;
}

function buildMcpSnippet(agent: AgentTarget, os: OsKind): string {
  const scriptPath =
    os === "unix"
      ? `${agent.unixDir.replace(/^~/, "/Users/<你的用户名>")}/prd-publish/scripts/prd.cjs`
      : `C:\\Users\\<你的用户名>\\${agent.winRelDir}\\prd-publish\\scripts\\prd.cjs`;
  return JSON.stringify(
    {
      mcpServers: {
        "prd-lab": {
          command: "node",
          args: [scriptPath, "mcp"],
        },
      },
    },
    null,
    2,
  );
}

function buildGlobalCliCmd(agent: AgentTarget, os: OsKind): string {
  if (os === "unix") {
    return `mkdir -p ~/.local/bin && ln -sf ${agent.unixDir}/prd-publish/scripts/prd.cjs ~/.local/bin/prd`;
  }
  return `$bin = Join-Path $env:USERPROFILE '.local\\bin'; New-Item -ItemType Directory -Force -Path $bin | Out-Null; Set-Content (Join-Path $bin 'prd.cmd') "@echo off\`r\`nnode \`"%USERPROFILE%\\${agent.winRelDir}\\prd-publish\\scripts\\prd.cjs\`" %*"`;
}

export function SkillDownloadCard({
  skillVersion,
  cliVersion,
  origin,
}: {
  skillVersion: string;
  cliVersion: string;
  origin: string;
}) {
  const [agentId, setAgentId] = useState<string>("claude");
  const [os, setOs] = useState<OsKind>("unix");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const agent = AGENTS.find((a) => a.id === agentId) ?? AGENTS[0]!;
  const installCmd = buildInstallCmd(agent, os);
  const mcpSnippet = buildMcpSnippet(agent, os);
  const globalCliCmd = buildGlobalCliCmd(agent, os);
  const expectedSkillPath =
    os === "unix"
      ? `${agent.unixDir}/prd-publish/SKILL.md`
      : `%USERPROFILE%\\${agent.winRelDir}\\prd-publish\\SKILL.md`;

  function copy(key: string, text: string, label: string) {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      toast.success(`已复制${label}`);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    });
  }

  return (
    <section
      id="skill-download"
      className="bg-white border border-ink-200 rounded-[var(--radius-lg)] shadow-[var(--shadow-sm)] p-5 scroll-mt-6"
    >
      <header className="flex items-start justify-between gap-4 flex-wrap sm:flex-nowrap mb-4">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-[15px] font-medium text-ink-900 flex items-center gap-1.5">
              <Bot size={14} strokeWidth={2.25} className="text-ink-700" />
              下载一站式 Skill
            </h2>
            <span className="text-[11px] font-mono text-ink-600 bg-ink-100 border border-ink-200 rounded-full px-2 py-0.5">
              v{skillVersion} · CLI/MCP v{cliVersion}
            </span>
          </div>
          <p className="text-[12px] text-ink-500 mt-1 leading-relaxed">
            zip 已内置单文件执行器、项目索引与差异脚本，并自动写入当前站点地址
            {origin ? (
              <>
                （<code className="font-mono text-[11px] text-ink-700">{origin}</code>）
              </>
            ) : null}
            ；更新时重下覆盖解压即可。
          </p>
        </div>

        <a
          href="/api/v1/skill"
          download="prd-publish-skill.zip"
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[var(--radius-md)] bg-ink-900 text-white text-[13px] font-medium hover:bg-ink-800 transition-colors flex-shrink-0"
        >
          <Download size={14} strokeWidth={2.25} />
          下载 Skill
        </a>
      </header>

      <div className="space-y-3">
        {/* 7 款 Agent 选择 + OS 切换 */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div
            role="tablist"
            aria-label="选择你的 Agent 工具"
            className="flex items-center gap-1 flex-wrap"
          >
            {AGENTS.map((a) => {
              const active = a.id === agent.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setAgentId(a.id)}
                  data-testid={`agent-tab-${a.id}`}
                  className={cn(
                    "px-2.5 py-1 rounded-[var(--radius-sm)] text-[12px] font-medium transition-colors border",
                    active
                      ? "bg-ink-900 text-white border-ink-900"
                      : "bg-white text-ink-600 border-ink-200 hover:bg-ink-50 hover:text-ink-900",
                  )}
                >
                  {a.label}
                </button>
              );
            })}
          </div>

          <div className="inline-flex items-center rounded-[var(--radius-sm)] border border-ink-200 bg-ink-50 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setOs("unix")}
              className={cn(
                "px-2 py-0.5 rounded-[3px] transition-colors",
                os === "unix" ? "bg-white text-ink-900 font-medium shadow-xs" : "text-ink-500 hover:text-ink-800",
              )}
            >
              macOS / Linux
            </button>
            <button
              type="button"
              onClick={() => setOs("windows")}
              className={cn(
                "px-2 py-0.5 rounded-[3px] transition-colors",
                os === "windows" ? "bg-white text-ink-900 font-medium shadow-xs" : "text-ink-500 hover:text-ink-800",
              )}
            >
              Windows
            </button>
          </div>
        </div>

        {/* 解压安装命令 */}
        <div>
          <p className="text-[12px] text-ink-600 mb-1.5">
            在下载目录运行下面这行命令装进 <strong className="text-ink-900">{agent.label}</strong>（更新时覆盖即可）：
          </p>
          <div className="flex items-start gap-1.5 bg-ink-50 border border-ink-200 rounded-[var(--radius-md)] px-3 py-2">
            <code
              className="flex-1 text-[11px] font-mono text-ink-800 select-all break-all leading-relaxed"
              data-testid="skill-install-cmd"
            >
              {installCmd}
            </code>
            <button
              type="button"
              onClick={() => copy("install", installCmd, "安装命令")}
              className="inline-flex items-center justify-center h-7 w-7 rounded-[var(--radius-sm)] text-ink-500 hover:text-ink-900 hover:bg-white transition-colors flex-shrink-0"
              aria-label="复制安装命令"
            >
              {copiedKey === "install" ? (
                <Check size={13} strokeWidth={2.5} className="text-[color:var(--color-success,#16a34a)]" />
              ) : (
                <Copy size={13} strokeWidth={2.25} />
              )}
            </button>
          </div>
        </div>

        {/* 验证提示 */}
        <div className="bg-ink-50 border border-ink-200 rounded-[var(--radius-md)] px-3 py-2.5 text-[12px] text-ink-700 leading-relaxed">
          <strong className="text-ink-900">装完验证</strong>：{agent.verifyHint} 解压后请确认文件位置为{" "}
          <code className="font-mono text-[11px] bg-white px-1 py-px rounded border border-ink-200">
            {expectedSkillPath}
          </code>
          。
        </div>

        {/* 可选 MCP & 全局 prd 软链 */}
        <details className="group border border-ink-200 rounded-[var(--radius-md)] bg-ink-50/40 overflow-hidden">
          <summary className="cursor-pointer list-none px-3 py-2.5 flex items-center gap-2 text-[12px] font-medium text-ink-700 hover:text-ink-900 hover:bg-ink-50 transition-colors">
            <Plug size={13} strokeWidth={2.25} className="text-ink-500 flex-shrink-0" />
            <span className="flex-1">可选：同时挂载 MCP 服务或配置全局 prd 命令</span>
            <span
              aria-hidden
              className="text-ink-400 text-[15px] leading-none transition-transform group-open:rotate-90"
            >
              ›
            </span>
          </summary>
          <div className="px-3 pb-3 pt-2 border-t border-ink-200 space-y-3 bg-white">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] font-medium text-ink-700 min-w-0">
                  MCP 配置片段（支持 stdio MCP 的客户端，如 Claude Code / Cursor / Antigravity / Codex）
                </span>
                <button
                  type="button"
                  onClick={() => copy("mcp", mcpSnippet, "MCP 配置")}
                  className="inline-flex items-center gap-1 text-[11px] text-ink-600 hover:text-ink-900 flex-shrink-0 whitespace-nowrap"
                >
                  {copiedKey === "mcp" ? <Check size={11} /> : <Copy size={11} />}
                  复制 JSON
                </button>
              </div>
              <pre className="px-3 py-2 bg-ink-50 border border-ink-200 rounded text-[11px] font-mono leading-relaxed text-ink-800 overflow-x-auto">
                {mcpSnippet}
              </pre>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] font-medium text-ink-700 min-w-0">
                  可选：把内置单文件执行器挂到全局 <code className="font-mono">prd</code> 命令（免 sudo）
                </span>
                <button
                  type="button"
                  onClick={() => copy("cli", globalCliCmd, "全局 CLI 命令")}
                  className="inline-flex items-center gap-1 text-[11px] text-ink-600 hover:text-ink-900 flex-shrink-0 whitespace-nowrap"
                >
                  {copiedKey === "cli" ? <Check size={11} /> : <Copy size={11} />}
                  复制命令
                </button>
              </div>
              <pre className="px-3 py-2 bg-ink-50 border border-ink-200 rounded text-[11px] font-mono leading-relaxed text-ink-800 overflow-x-auto whitespace-pre-wrap break-all">
                {globalCliCmd}
              </pre>
            </div>
          </div>
        </details>
      </div>
    </section>
  );
}
