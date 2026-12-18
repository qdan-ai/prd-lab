# 授权登录、多 Agent 接入与环境排错

适用：首次使用、未登录（`not_logged_in`）、Token 失效（`401`）、缺少个人密码（`personal_password_required`）、配置 MCP 或多 Agent 排错。

---

## 1. 定位执行器（零门槛，无需编译源码）

本 Skill 包已自带零依赖单文件 CLI + stdio MCP：`scripts/prd.cjs`，同级 `config.json` 已预置主站地址 `{{ENDPOINT}}`。

- **优先检测 MCP**：如果当前会话已挂载 PRD-Lab MCP 工具（能看到 `doctor`、`list_projects`、`push` 等），日常操作优先调 MCP；**登录授权仍需跑终端命令**。
- **使用内置 CLI**：将 `<SKILL_DIR>` 替换为本 `SKILL.md` 所在目录的绝对路径：
  ```bash
  node "<SKILL_DIR>/scripts/prd.cjs" doctor --json
  ```
- **不要**建议用户执行 `npm i -g @prd-lab/prd-cli` 或克隆 PRD-Lab 源码仓库编译。

## 2. 首次本人授权（浏览器一键确认）

检查 `doctor --json`：
- 若 `loggedIn: false` 或 `tokenValid: false`，执行或引导用户执行登录命令（`config.json` 会自动作为默认 `--endpoint`，显式带上更清晰；可加 `--app "<当前AI工具名>"` 让授权页显示来源）：

```bash
node "<SKILL_DIR>/scripts/prd.cjs" login --endpoint {{ENDPOINT}} --app "<工具名>"
```

**沙箱 / 无头环境兜底**：
- `login` 需要在本机 `127.0.0.1:8765..8775` 起临时回环服务接收浏览器回调，并会直接打印完整的授权链接。
- 如果 Agent 终端处于不允许监听本地端口或无网络的沙箱中，**不要反复重试**，直接把上面这一行完整命令发给用户，请用户在本机终端执行、在浏览器点击「授权」后回复「好了」，再重新跑 `doctor --json` 继续任务。

**个人密码前置（共享密码账号必看）**：
- 若授权页提示需先设置个人密码（或 API 返回 `403 personal_password_required`），请引导用户先访问 `{{ENDPOINT}}/settings/password` 设置个人密码，设置完成后再重新运行 `login`。

**安全纪律**：
- Token 仅保存在用户目录 `~/.prdrc`（权限 `0600`，Windows 为 `%USERPROFILE%\.prdrc`）。
- **严禁**读取/展示 `~/.prdrc` 明文内容、让用户在聊天框粘贴 Token、或将 Token 写入项目文件 / Git remote / 日志。

## 3. 检查 Git 身份（仅协同项目首次提交需要）

查看 `doctor --json` 中的 `git` 字段：
- `git.available === false` → 引导安装 Git（[git-scm.com](https://git-scm.com/downloads)），安装后重启终端/AI 工具。
- `git.userName` 或 `git.userEmail` 为空 → 首次 `push` 会遇到 `git_identity_missing`。仅在当前需求仓库设置**局部**身份（不改用户全局 Git 配置，不猜测真实公司邮箱）：
  ```bash
  git config --local user.name "<用户的PRD-Lab姓名>"
  git config --local user.email "<经用户确认的邮箱或姓名拼音@local.invalid>"
  ```

## 4. 七款主流 Agent 的 Skill 与 MCP 目录对照

| Agent 工具 | 全局 Skill 目录（macOS / Linux） | Windows 目录 |
|---|---|---|
| Claude Code | `~/.claude/skills/prd-publish/` | `%USERPROFILE%\.claude\skills\prd-publish\` |
| Cursor | `~/.cursor/skills/prd-publish/` | `%USERPROFILE%\.cursor\skills\prd-publish\` |
| Codex | `~/.codex/skills/prd-publish/` | `%USERPROFILE%\.codex\skills\prd-publish\` |
| Antigravity | `~/.gemini/config/skills/prd-publish/` | `%USERPROFILE%\.gemini\config\skills\prd-publish\` |
| Trae | `~/.trae/skills/prd-publish/` | `%USERPROFILE%\.trae\skills\prd-publish\` |
| OpenCode | `~/.config/opencode/skills/prd-publish/` | `%USERPROFILE%\.config\opencode\skills\prd-publish\` |
| WorkBuddy | `~/.workbuddy/skills/prd-publish/` | `%USERPROFILE%\.workbuddy\skills\prd-publish\` |

### MCP 配置示例（通用 stdio MCP）

```json
{
  "mcpServers": {
    "prd-lab": {
      "command": "node",
      "args": ["<SKILL_DIR>/scripts/prd.cjs", "mcp"]
    }
  }
}
```

## 5. 常见环境排错

| 现象 | 原因与处理 |
|---|---|
| `node: command not found` | 本机未装 Node.js 20+ 或不在 PATH；请到 nodejs.org 安装 LTS 版本后重启 AI 工具 |
| 浏览器没自动弹出授权页 | 直接点击/复制终端打印的 `[prd] 授权链接：...` 在浏览器打开 |
| 授权页报 `personal_password_required` | 账号仍用共享密码，先去 `{{ENDPOINT}}/settings/password` 设个人密码 |
| `OAuth: 无空闲端口 8765..8775` | 8765–8775 端口全被占用，释放后重试 |
| `endpoint_unreachable` | 检查网络与 `endpoint`；切勿使用 `0.0.0.0` 或随意切换生产/开发站 |
| 移动了 Skill 目录后 Git 报凭证失败 | 在项目目录用新路径的 `prd.cjs` 重新跑一次 `pull` 或 `push`，会自动刷新本地仓库 Git credential helper 路径 |
| 多台电脑或换账号 | 用本人账号重跑 `login --endpoint {{ENDPOINT}}` 覆盖本机 `~/.prdrc`，不复用他人配置 |
