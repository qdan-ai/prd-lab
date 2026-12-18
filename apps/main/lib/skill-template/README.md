# PRD-Lab Publish Skill（一站式官方版）

版本：见同目录 `version.txt` · 默认主站：`{{ENDPOINT}}`（写入同目录 `config.json`）。

**装完本 Skill 包即可直接指挥你的 AI Agent 上传方案、自动补齐版本描述、自动生成 `AGENTS.md` 项目索引、默认生成分享链接、拉取同事最新需求并分析具体变化。**

本包已内置零依赖单文件 `scripts/prd.cjs`（完整 CLI + stdio MCP 服务），**无需克隆 PRD-Lab 源码仓库、无需安装 pnpm、无需手动编译**。

---

## 前置准备

1. **本机已安装 Node.js 20+**（终端跑 `node -v` 验证；未安装可到 [nodejs.org](https://nodejs.org/) 下载 LTS 版）。
2. **本机已安装 Git**（协同项目需要；终端跑 `git --version` 验证）。
3. **已在 PRD-Lab 设置个人密码**：若你的账号目前仍用共享密码登录，请先访问 `{{ENDPOINT}}/settings/password` 设置个人密码（共享密码账号无法授权签发令牌）。

---

## 第一步：安装 Skill 到你的 AI 工具

下载 `prd-publish-skill.zip` 后，按你使用的 AI 工具执行对应命令解压（解压后目标目录下应直接出现 `prd-publish/SKILL.md`、`prd-publish/scripts/prd.cjs`、`prd-publish/config.json` 等文件，不要多套一层目录）：

### macOS / Linux

| AI 工具 | 一键安装 / 升级命令（`-o` 自动覆盖旧版） |
|---|---|
| **Claude Code** | `mkdir -p ~/.claude/skills && unzip -o prd-publish-skill.zip -d ~/.claude/skills/` |
| **Cursor** | `mkdir -p ~/.cursor/skills && unzip -o prd-publish-skill.zip -d ~/.cursor/skills/` |
| **Codex** | `mkdir -p ~/.codex/skills && unzip -o prd-publish-skill.zip -d ~/.codex/skills/` |
| **Antigravity** | `mkdir -p ~/.gemini/config/skills && unzip -o prd-publish-skill.zip -d ~/.gemini/config/skills/` |
| **Trae** | `mkdir -p ~/.trae/skills && unzip -o prd-publish-skill.zip -d ~/.trae/skills/` |
| **OpenCode** | `mkdir -p ~/.config/opencode/skills && unzip -o prd-publish-skill.zip -d ~/.config/opencode/skills/` |
| **WorkBuddy** | `mkdir -p ~/.workbuddy/skills && unzip -o prd-publish-skill.zip -d ~/.workbuddy/skills/` |

### Windows（PowerShell）

将下方 `<工具目录>` 替换为对应路径（如 `.claude\skills`、`.cursor\skills`、`.codex\skills`、`.gemini\config\skills`、`.trae\skills`、`.config\opencode\skills`、`.workbuddy\skills`）：

```powershell
$dest = Join-Path $env:USERPROFILE "<工具目录>"
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Expand-Archive -Path ".\prd-publish-skill.zip" -DestinationPath $dest -Force
```

> 首次新建 skills 目录后，请**完全退出并重启**对应 AI 工具（部分工具如 Claude Code 首次扫描目录需要重启；后续覆盖升级一般自动生效）。

---

## 第二步：直接开口用（首次会自动引导浏览器授权）

打开你的 AI 工具，进入方案目录，直接说自然语言：

- 「把这个方案上传到 PRD-Lab」
- 「拉取 xxx 项目的最新正式需求，告诉我相比 V1.0 具体改了什么」
- 「把刚才改的交互同步到草稿，顺便帮我申请定稿」
- 「给这个项目的分享链接加个随机密码」
- 「把张三加进这个项目当成员」

首次使用时，Agent 运行自检发现未登录，会给出授权命令并拉起浏览器打开 `{{ENDPOINT}}/cli/auth`——你只需确认是自己的账号并点一下「授权」，之后全程一句话指挥即可。

---

## 可选：接入 `prd mcp`（给偏好 MCP 或无自由终端的客户端）

本包自带的 `scripts/prd.cjs` 同时是完整的 stdio MCP 服务（共 27 个工具）。在你的 AI 客户端 MCP 配置里加入如下条目（将路径替换为实际解压路径）：

```json
{
  "mcpServers": {
    "prd-lab": {
      "command": "node",
      "args": ["/你的实际路径/prd-publish/scripts/prd.cjs", "mcp"]
    }
  }
}
```

如果习惯在终端直接敲 `prd` 命令，也可做一条可选软链（macOS / Linux，免 sudo）：

```bash
mkdir -p ~/.local/bin
ln -sf "/你的实际路径/prd-publish/scripts/prd.cjs" ~/.local/bin/prd
```

---

## 目录说明

```text
prd-publish/
├── SKILL.md                    # 主指令书
├── config.json                 # 当前主站地址与版本信息（随下载自动生成）
├── version.txt                 # Skill 版本号
├── README.md                   # 本文件
├── examples.md                 # 高频对话示例
├── scripts/
│   ├── prd.cjs                 # 零依赖单文件 CLI + stdio MCP
│   ├── project-index.mjs       # AGENTS.md 项目索引本地校验与安全写入
│   └── compare-commits.mjs     # 只读安全 Git diff 证据采集
└── references/                 # 按需加载的专项手册
```

## 升级

主站更新后，回 `{{ENDPOINT}}/settings/tokens` 重新下载 `prd-publish-skill.zip` 并按第一步覆盖解压即可（同时升级 Skill、内置 CLI 与 MCP，个人登录态 `~/.prdrc` 保留不受影响）。
