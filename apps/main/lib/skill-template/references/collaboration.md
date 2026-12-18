# 协同项目全流程：新建、上传、自动补齐描述、定稿审核、成员与预览

协同项目（`kind: "collab"`）基于原生 Git 管理文档、Demo 与版本历史：每个版本有唯一作者（仅草稿可推），作者做完后**申请定稿**，由**项目创建者**审核通过后成为**正式内容**（创建者自己的版本申请即直接定稿）。

> 下文命令均用 `PRD` 代表 `node "<SKILL_DIR>/scripts/prd.cjs"`（或新版全局 `prd`）；若会话已挂载 PRD-Lab MCP，优先调对应括号内 MCP 工具名。

---

## 一、定位或新建协同项目（默认一律建协同项目）

1. 先查已有项目：`PRD list projects --json`（MCP：`list_projects`）。
   - 如果当前目录已关联协同项目（`doctor --json` 显示 `directory.kind === "collab"`），确认就是用户目标后直接复用。
   - 如果用户指定了已有项目名或项目链接，从 `list projects` 核对真实 `id`、`name`、`kind` 与角色（不凭空编 ID；多个重名则请用户确认）。
2. **新建项目（默认走协同项目）**：
   - 确认可见性：默认 `private`；用户提到「给团队/部门看」「团队项目」时用 `--visibility team`（按创建者所在部门生效，详见 [errors-and-sharing.md](errors-and-sharing.md)）。
   - ⚠️ **防止误把外层无关仓库关联成远端**：`project create --type collab` 若在已有 Git 仓库内执行，会自动配置远端并写 `.prdrc.json`。建项目前先查 `git rev-parse --show-toplevel`：如果当前目录在无关外层仓库内，请先切到独立项目目录（或临时空目录）再创建！
   ```bash
   PRD project create "<项目名>" --type collab [--visibility team] --json
   # MCP: create_project { name, type: "collab", visibility }
   ```

## 二、准备独立 Git 目录

- **空目录 / 新目录**：直接拉取项目基线（自动 `git init`、配置远端与凭证助手、写 `.prdrc.json`）：
  ```bash
  PRD pull "<目标目录>" --project <项目ID> --json
  # MCP: pull { dir, project }
  ```
- **已有资料目录**：
  - 核对 `git rev-parse --show-toplevel`：若不是 Git 仓库，先 `git init`；若处于无关外层大仓库子目录，优先新建独立接入目录并拷贝本方案资料（避免把外层无关文件推上去）。
  - 核对 `git status --short`，排除 `.env`、密钥、`node_modules`、缓存、Skill 目录等无关内容。
  - 若项目已有正式定稿内容且本地仓库历史无关，直接推会报 `unrelated_histories`；请先在新目录 `PRD pull --project <项目ID>` 再拷入资料。

## 三、确定草稿版本

```bash
PRD list versions <项目ID> --json
# MCP: list_versions { projectId }
```

对照当前用户（`doctor --json` 的 `user.id`）处理：

| 情况 | 动作 |
|---|---|
| 有 1 个自己的 `draft` | 直接复用该版本 |
| 有多个自己的 `draft` | 列出编号与名称让用户选，推送时带 `--version <编号>`（会自动记入 `.prdrc.json`） |
| 没有自己的 `draft` | 准备 `name`、`number`（项目内唯一，如 `V1.0` / `V1.3`，不能含 `/`）、`goal`、初始 `description`（缺失信息优先结合用户任务和本地文档草拟，不足再简短补问），然后新建：<br>`PRD version create <项目ID> "<名称>" --number <编号> --goal "<目标>" --description "<描述>" --json`<br>（MCP：`create_version`） |
| 版本为 `pending`（待审核） | **不要直接 push**！提示用户「该版本已申请定稿，需撤回后才能修改」，用户同意后 `PRD version withdraw <版本ID> --json`（MCP：`withdraw_version`）回到 `draft` 再推 |
| 版本为 `finalizing` | 告知定稿正在处理，稍后查状态，停下 |
| 要基于已定稿版本打补丁 | 新建修订：`PRD version create <项目ID> "<修订名>" --revision-of <系列当前定稿版本ID> [--number V1.0.1] --json`（编号可省，平台自动建议） |

## 四、上传前自动维护 `AGENTS.md` 项目索引

按 [package-and-preview.md](package-and-preview.md) 检查仓库根目录 `AGENTS.md`：
1. 扫描仓内真实文档与 Demo 路径（相对根目录、大小写精确、非软链）。
2. 若缺少 `AGENTS.md` 或缺少 `prdlab-index/1` 专节，自动生成合法索引 JSON（**填真实 `projectId`，省略 `versionId`**，避免并行分支冲突）并通过 `node "<SKILL_DIR>/scripts/project-index.mjs" --root "<项目根>" --config "<临时json>" --write --project <项目ID>` 写入；临时 JSON 放在仓库目录之外，用完删除。
3. 若已有合规专节，按文件增删与本期目标增量更新专节，**绝不动标记之外用户自定义的任何内容**；若标记重复或顺序错乱，停下交用户手工整理。

## 五、推送方案（`push`）

1. 检查提交说明（`change_note`）：用户原话已说明改了什么直接用，否则结合本次 `git diff` 提炼或简短问一句。
2. 推送前核对 `git status --short`，确保不会把无关文件随 `git add -A` 一并提交；核对 `git.userName`/`git.userEmail` 已配置。
3. 执行推送（协同项目**不传 `--renderer`**）：
   ```bash
   PRD push "<项目目录>" --json --change-note "<提交说明>" [--project <项目ID>] [--version <编号>]
   # MCP: push { dir, changeNote, project, version }
   ```
   - 返回 `merge_conflict` → 展示 `details.files` 与冲突两侧要点，请用户决策后解决并 `git add` + `git commit`，再重推。**严禁静默选 ours/theirs**。
   - 返回 `git_identity_missing` → 按 [install-and-auth.md](install-and-auth.md) 仅在当前仓库配置局部 `user.name`/`user.email` 后重推。

## 六、推后自动闭环（自动补齐版本描述 + 默认生成分享链接 + 预览）

`push` 成功后，顺手完成以下 3 件事，再一次性简洁回报用户：

1. **自动归并补齐当前草稿版本描述**：
   - 读取当前版本详情（或本次 `git diff` / commit 摘要）与已有 `description`。
   - 若本次有实质业务规则、PRD 文档或原型功能变动，将新变动与原 `description` **去重合并**（无序列表，用 `新增:` / `调整:` / `修复:` 分类，**不机械在末尾重复追加**），调用 `version edit` 回写（纯修错别字/微调排版可跳过）：
     ```bash
     PRD version edit <版本ID> --description "<去重合并后的描述，每行一条>" [--expected-rev <rev>] --json
     # MCP: edit_version { versionId, description, expectedRev }
     ```
   - 在最终回复中明示更新后的版本描述，告诉用户「不满意可一句话让我调整」。
2. **默认查/建分享链接（无权则优雅降级为预览链接）**：
   - 先查该项目是否已有活跃分享链接：`PRD share list <项目ID> --json`（MCP：`share_list`）。
   - **有权限（`lead` / `admin`）**：
     - 已有链接 → 直接复用；
     - 无链接（`{"share":null}`）→ 默认创建无密码链接：`PRD share create <项目ID> --json`（MCP：`share_create`）；
     - 同时给出项目访客链接 `<shareUrl>` 与直达本次版本的链接 `<shareUrl>?version=<版本ID>`，并提示「默认无密码，如需加密码随时告诉我（原地生效不换链接）」。
   - **普通成员（`member`）遇 `403 forbidden_role`**：
     - **不要报错失败**！立即调用在线预览链接：
       ```bash
       PRD version preview-link <版本ID> --json
       # MCP: preview_link { versionId }
       ```
     - 返回站内项目链接 `{{ENDPOINT}}/projects/<项目ID>` + 1 小时在线预览地址，并温和提示「你当前是项目普通成员，如需外部访客分享链接请联系项目创建者/管理员在项目页顶部点『分享』开启（或将你设为项目管理员）」。
3. **网页验收与诚实汇报**：
   - 若工具具备浏览器访问能力且用户要求验收，打开预览链接检查入口、PRD 与原型交互；否则如实注明「上传已完成，网页未验证」。

---

## 七、申请定稿、审核与撤回

### 1. 申请定稿（仅版本作者）
1. 先跑服务端索引预检，确保 Git 树上的 `AGENTS.md` 100% 合规（尤其创建者自己的版本申请即定稿，不合格会直接 422 退回）：
   ```bash
   PRD version index-check <版本ID> --json
   # MCP: index_check { versionId }
   ```
   若 `indexReport.ok === false`，逐条修复 → 重新 `push` → 复检通过后再继续。
2. 查看版本相对目标线的完整改动（`PRD version review <版本ID> --json`），重新总结、去重整理最终版本描述，**展示给用户确认**（记住当前 `rev`）。
3. 用户确认后提交申请：
   ```bash
   PRD version submit <版本ID> --description "<最终描述>" --expected-rev <rev> --json
   # MCP: submit_version { versionId, description, expectedRev }
   ```
   - `result: "pending"` → 已冻结提交进入待审核，等项目创建者审核；若 `indexReport` 有问题提醒先撤回修补再推；
   - `result: "final"` → 创建者自己的版本已直接定稿成为正式内容；
   - `result: "executing"` → 定稿处理中，稍后查 `list versions` 确认结果，不要重复提交；
   - `behind_target` → 正式内容已更新，先执行一次 `PRD push` 同步目标线，再重新预检与申请。

### 2. 撤回申请（仅版本作者）
```bash
PRD version withdraw <版本ID> --json
# MCP: withdraw_version { versionId }
```

### 3. 审核通过 / 退回（仅项目创建者）
1. 先执行只读审阅，记下 `rev` 与冻结提交 `submittedOid`：
   ```bash
   PRD version review <版本ID> --json
   # MCP: review_version { versionId }
   ```
   把编号、名称、最终描述、冻结提交（前 12 位）、改动文件与 `indexReport` 展示给用户；如用户要看业务细节，按 [pull-and-diff.md](pull-and-diff.md) 采集真实 diff。
2. **通过定稿**：先复述「通过后冻结提交 `<前12位>` 将成为正式内容并打标签」，用户确认后**必须带 `--expected-rev <rev>`**：
   ```bash
   PRD version approve <版本ID> --expected-rev <rev> --json
   # MCP: approve_version { versionId, expectedRev }
   ```
   ⚠️ 遇到 `state_changed` 时**绝不去掉 `--expected-rev` 重试**，必须重新 `review` 让用户确认新内容！
3. **退回**：问清原因后执行：
   ```bash
   PRD version return <版本ID> --expected-rev <rev> --reason "<退回原因>" --json
   # MCP: return_version { versionId, expectedRev, reason }
   ```

---

## 八、版本编辑、放弃/恢复、预览链接与成员管理

| 场景 | CLI 命令 | MCP 工具 | 权限与注意 |
|---|---|---|---|
| 修改草稿名称/目标/描述 | `PRD version edit <vid> [--name …] [--goal …] [--description …] [--expected-rev <rev>] --json` | `edit_version` | 仅草稿；作者改自己的，lead/admin 可改所有人的；编号不可改 |
| 预检项目索引 | `PRD version index-check <vid> --json` | `index_check` | 任何可读者 |
| 获取 1 小时在线预览地址 | `PRD version preview-link <vid> [path] --json` | `preview_link` | 任何可读者 |
| 放弃草稿/待审核版本 | `PRD version abandon <vid> [--expected-rev <rev>] --yes --json` | `abandon_version` | 作者或创建者；**先向用户确认**（编号不可复用，但可恢复） |
| 恢复已放弃版本 | `PRD version resume <vid> [--expected-rev <rev>] --json` | `resume_version` | 作者或创建者 |
| 查看成员列表 | `PRD member list <pid> --json` | `member_list` | 项目成员 |
| 查看可添加的站内账号 | `PRD member candidates <pid> --json` | `member_candidates` | 仅创建者 |
| 添加成员 / 设管理员 | `PRD member add <pid> <用户名或UUID> [--role admin\|member] --json` | `member_add` | 仅创建者 |
| 调整成员角色 | `PRD member role <pid> <用户UUID> <admin\|member> --json` | `member_set_role` | 仅创建者（不能改创建者本人） |
| 移除成员 | `PRD member remove <pid> <用户UUID> --yes --json` | `member_remove` | 仅创建者；**先向用户确认** |
