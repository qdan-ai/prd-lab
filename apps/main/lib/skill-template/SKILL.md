---
name: prd-publish
description: PRD-Lab 方案交付与需求协作官方助手。用于把本地需求文档（PRD）、原型 Demo 或画板上传到 PRD-Lab、生成并管理分享链接/访问密码、拉取最新正式需求、对比不同版本的真实业务变更、管理版本（新建/草稿迭代/自动补齐版本描述/自动生成 AGENTS.md 项目索引/申请定稿/审核/修订/编辑/放弃）以及管理项目成员。触发词包括：上传方案、推到 PRD-Lab、发版、给老板看、分享链接、加密码、改密码、拉取需求、同步最新、看改了什么、版本对比、新建项目、新建版本、提交方案、申请定稿、审核、通过、退回、修订、生成项目索引、加成员、PRD-Lab。
---

# PRD-Lab 方案交付与需求协作助手

官方一站式 Skill（主站默认地址：`{{ENDPOINT}}`，详见同目录 `config.json`）。本包已内置零依赖单文件 CLI 与 stdio MCP 服务（`scripts/prd.cjs`），**无需 PM 克隆源码仓库、无需 pnpm、无需 `npm install`**。

## 执行通道选择（MCP 与内置 CLI 双通道）

1. **已挂载 PRD-Lab MCP 工具时**（会话中可见 `doctor`、`list_projects`、`push`、`pull`、`edit_version`、`index_check`、`share_list`、`share_create`、`share_password` 等工具）：
   - 常规查询、上传、版本管理、预检、审核、分享与成员操作**优先调用 MCP 工具**（结构化入参，减少 shell 转义问题）。
   - 首次登录授权（`login`）以及运行本机辅助脚本（`scripts/project-index.mjs`、`scripts/compare-commits.mjs`）时使用终端命令。
2. **未挂载 MCP 工具时**：
   - 统一通过本 Skill 内置的单文件执行器运行命令（把 `<SKILL_DIR>` 替换为本 `SKILL.md` 所在目录的绝对路径）：
     ```bash
     node "<SKILL_DIR>/scripts/prd.cjs" <子命令...>
     ```
   - 若用户机器 PATH 中已有版本 `>=` 本包 `version.txt` 的全局 `prd` 命令，也可直接用 `prd`。**切勿**建议用户执行 `npm i -g @prd-lab/prd-cli` 或克隆 PRD-Lab 仓库编译源码。

## 第一步：识别任务与环境自检

- **仅回答流程问题、审阅本地文件或修改文案**：不要触发登录、上传、定稿或分享等外部写操作。
- **涉及实际操作 PRD-Lab**：先定位用户指定目录并执行一次环境自检（MCP 调 `doctor`，或 CLI 跑 `node "<SKILL_DIR>/scripts/prd.cjs" doctor --json`）。
  - `not_logged_in` / `token_invalid` → 按 [安装与授权](references/install-and-auth.md) 引导本人完成浏览器授权（自动带 `--endpoint {{ENDPOINT}}`；若账号仍用共享密码，先引导去 `{{ENDPOINT}}/settings/password` 设置个人密码）。
  - `endpoint_unreachable` → 提示检查网络或主站地址，切勿把站点改成 `0.0.0.0` 或随意切换生产/测试站。
  - 从 `doctor --json` 记下：`user`、`collabEnabled`（服务端是否开启协同项目）、`git`（是否可用及是否配置了 `user.name`/`user.email`）、`directory`（当前目录已关联的项目类型与状态）。

## 项目类型路由（默认新建协同项目）

- **已有项目 / 已关联目录**：严格尊重其真实 `kind`（`doctor --json` 或 `list_projects` 返回的 `collab` vs `upload` / `repo`）。
- **新建项目**：只要 `collabEnabled === true` 且用户**未明确要求**旧普通项目或画板上传（`html-canvas` / `pm-canvas`），**默认一律创建协同项目**（`--type collab`）。仅在用户明确指定普通静态 demo / 画板上传，或服务端未开启协同（`collabEnabled === false`）时，才走旧普通上传项目。

## 按需读取参考文档（同一任务只读所需文件）

| 任务场景 | 读取文档 |
|---|---|
| 首次登录授权、个人密码前置、7 款 Agent 与 MCP 配置、排错 | [references/install-and-auth.md](references/install-and-auth.md) |
| **协同项目**：新建、接入、上传草稿、自动补齐版本描述、预检索引、默认分享、定稿/审核、修订、编辑/放弃、成员 | [references/collaboration.md](references/collaboration.md) |
| **资料整理与索引**：原件保护、自动生成/校验 `AGENTS.md`（`scripts/project-index.mjs`）、防泄漏检查、在线预览验收 | [references/package-and-preview.md](references/package-and-preview.md) |
| **拉取与差异对比**：拉取正式版/他人方案、同步保留基线、真实 Git diff 采集（`scripts/compare-commits.mjs`）与业务差异报告 | [references/pull-and-diff.md](references/pull-and-diff.md) |
| **旧普通项目兼容**：`default`/`html-canvas`/`pm-canvas` renderer 判别、`--force-new`、快照时间轴、改名归档 | [references/legacy-upload.md](references/legacy-upload.md) |
| **错误码与分享密码**：全量错误码人话处理（含部门 404/个人密码 403）+ 原地加/改/去密码与 `--rotate` 规则 | [references/errors-and-sharing.md](references/errors-and-sharing.md) |
| PM 可直接参考的高频对话示例 | [examples.md](examples.md) |

## 核心红线（任何场景必须遵守）

1. **严禁凭空编造 ID**：所有 `projectId` / `versionId` / `snapshotId` / `shareId` / `rev` 必须来自实际命令或工具返回。
2. **保护本地工作区与隐私**：创建协同项目或推送前务必核对 `git rev-parse --show-toplevel` 与 `git status --short`，绝不把外层工作区、`.env`、`.prdrc`、密钥、Skill/CLI 目录或无关大文件误提交；绝不把 API Token 写进 Git remote、代码、报告或对话输出；也绝不让用户在聊天框粘贴 Token。
3. **协同项目默认闭环**：
   - 上传前自动检查/生成合规 `AGENTS.md` 项目索引（用 `scripts/project-index.mjs` 本地校验，省略 `versionId`），不破坏用户在标记外的自定义内容；
   - 草稿 `push` 成功后，若有实质业务/文档/原型变动，自动归并去重调用 `version edit` / `edit_version` 更新当前草稿版本描述，并在回复中展示更新结果；
   - 上传成功后默认查/建分享链接（已有则复用，没有则创建默认无密码链接；若当前为普通成员 `member` 遇 `403 forbidden_role`，不报错，自动降级返回站内项目链接 + `version preview-link` 预览地址并说明权限）。
4. **原地改密优先**：给已有分享链接加密码、改密码或去密码，默认用 `share password` / `share_password` 原地生效（URL 不变）；仅当用户明确要求「换一条新链接并作废旧链接」且确认后，才用 `share create --rotate`。密码只展示一次，提醒用户保存。
5. **不可逆与高影响操作须确认**：审核通过（`approve` 须先 `review` 并带 `--expected-rev`，遇 `state_changed` 必须重新 `review` 严禁去掉锁硬过）、申请定稿（先展示最终去重描述并跑 `index-check`）、放弃版本（`abandon`）、归档（`archive`）、移除成员（`member remove`）、换链接（`--rotate`）均须先向用户复述影响并获确认。
6. **冲突与证据诚实**：合并冲突绝不擅自选 `ours`/`theirs`，列出冲突文件与两侧要点交用户决策；总结「改了什么」须读真实 Git diff，二进制或截断部分须如实标注未核对；未在浏览器打开页面验收时，如实注明「上传已完成，网页未验证」。
7. **不绕过官方通道**：不直接 `curl` 业务 API；协同项目绝不直接 `git push` 到 `main`、维护线或他人版本分支；所有远端写入走 `prd` CLI 或 `prd mcp`。

## 回报结果模板

完成后给用户简洁、人话、可点击的结果：项目与版本信息（含状态与更新后的版本描述）、分享链接（或降级后的站内链接 + 在线预览链接）、关键改动摘要，以及是否存在未验证项或提醒。**不要**向用户倾倒原始 JSON 或 Token 片段。
