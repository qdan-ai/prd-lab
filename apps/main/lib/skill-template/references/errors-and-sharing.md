# 分享链接管理与全量错误码排查

> 下文 `PRD` 代表 `node "<SKILL_DIR>/scripts/prd.cjs"`（或新版全局 `prd`）；已挂载 MCP 时调用括号内对应工具。

---

## 一、分享链接与访问密码管理

### 核心规则
- **协同项目**：分享是**项目级**（1 个项目最多 1 条有效链接），传 `<项目ID>` 或在项目目录内省略参数；链接后加 `?version=<版本ID>` 可直达某一版。仅项目创建者（`lead`）与项目管理员（`admin`）可管理分享。
- **普通上传项目**：分享是**方案级**（1 个方案最多 1 条有效链接），传 `push` 输出顶层的 `<versionId>`（不是 `snapshot.id`）或在目录内省略参数。
- **权限独立**：外部访客分享链接（`/share/<shareId>`）独立授权，不受项目 `private` / `team` 与部门范围影响。

### 高频操作速查

| 意图 | 命令（CLI / MCP） | 说明 |
|---|---|---|
| 查询现有链接 | `PRD share list [target] --json`<br>（MCP：`share_list`） | 上传后一律先查后建，已有直接复用 |
| 新建链接（默认无密码） | `PRD share create [target] [--password "<6-200字>" \| --random] --json`<br>（MCP：`share_create`） | 默认无密码；带密码时明文只显示一次，务必提醒用户保存 |
| **原地加密码 / 改密码（推荐，不换链接）** | `PRD share password [target] --set "<新密码>" --json`<br>或 `--random --json`<br>（MCP：`share_password`） | **原链接地址不变**！旧访客重新访问时需输入新密码，不需要重发链接 |
| **原地移除密码（不换链接）** | `PRD share password [target] --remove --json`<br>（MCP：`share_password { remove: true }`） | 原链接不变，改为无密码访问 |
| 轮换换新链接（作废旧链接） | `PRD share create [target] --rotate [--password … \| --random] --json`<br>（MCP：`share_create { rotate: true }`） | ⚠️ **先复述「旧链接会立即永久失效」并经用户确认后再执行** |
| 撤销分享链接 | `PRD share revoke <shareId> --json`<br>（MCP：`share_revoke`） | ⚠️ 先复述影响并经用户确认 |

### 协同项目普通成员（`member`）降级规则
- 当普通成员上传完成后调用 `share list` / `share create` 收到 `403 forbidden_role` 时，**不要把整个上传任务报成失败**！
- 立即调用 `PRD version preview-link <版本ID> --json`（MCP：`preview_link`）拿 1 小时在线预览地址，连同站内项目链接 `{{ENDPOINT}}/projects/<项目ID>` 一起交给用户，并温和提示需项目创建者/管理员在项目页顶部点「分享」开启外部链接（或将自己设为项目管理员）。

---

## 二、部门与可见性规则（Scheme A）

- 新建项目（协同或普通）默认 `visibility: "private"`（仅创建者/项目成员可见）；用户明确要给同事/团队看时用 `--visibility team`。
- `team` 项目会自动固化创建者当前所属部门，站内对**同部门成员、授权可见部门负责人、全部门可见账号及站点管理员**只读可见（跨部门协作仍可通过「项目成员」加入）。
- 跨部门无权查看的站内项目，接口会返回 **`404 not_found`**（不会暴露项目是否存在）。

---

## 三、全量错误码人话翻译与处理表

### A. 认证、账号与环境类

| error_code / 现象 | HTTP | 给用户的人话 + 下一步动作 |
|---|---|---|
| `not_logged_in` / `~/.prdrc 不存在` | — | **停下**。按 [install-and-auth.md](install-and-auth.md) 执行 `login --endpoint {{ENDPOINT}}` 完成浏览器授权后再继续 |
| `unauthorized` / `token_invalid` | 401 | **停下不重试**。告知「PRD-Lab 登录凭证已失效或被撤销」，重新运行 `login --endpoint {{ENDPOINT}}` 后继续 |
| `personal_password_required` | 403 | **停下**。告知「当前账号还在使用共享密码，无法授权 AI 工具或建协同项目。请先到 `{{ENDPOINT}}/settings/password` 设置个人密码，完成后重新授权」 |
| `git_identity_missing` / `Author identity unknown` | 400 | 仅在当前项目仓库设置局部 `git config --local user.name` 与 `user.email` 后重试 `push`（不改全局配置） |
| `endpoint_unreachable` | — | **停下**。核对网络和 `config.json` / `~/.prdrc` 中的站点地址；不用 `0.0.0.0` 替代站点地址 |

### B. 协同项目类

| error_code | HTTP | 给用户的人话 + 下一步动作 |
|---|---|---|
| `collab_project_required` | 400 | 当前目录未关联协同项目：从 `details.candidates` 让用户选择或新建协同项目 |
| `not_git_repo` | 400 | 当前目录不是 Git 仓库：新目录先 `prd pull <目录> --project <ID>`；已有资料目录确认独立后先 `git init` |
| `no_draft_version` | 409 | 你在该项目还没有草稿版本：新建一个版本（`version create`）再推 |
| `multiple_draft_versions` | 409 | 从 `details.candidates` 列出草稿编号与名称让用户选，重推时带 `--version <编号>` |
| `version_pending` | 409 | 该版本已申请定稿并冻结，不能直接推送或修改：征得同意后先 `version withdraw` 撤回再改 |
| `version_finalizing` | 409 | 定稿正在处理中：稍后用 `list versions` 查看结果，不要重复申请 |
| `version_not_draft` | 409 | 只有草稿可以修改/推送：已定稿的版本要修补请 `version create --revision-of <定稿ID>` 开修订 |
| `change_note_required` | 400 | 补充一句提交说明（`--change-note`）后重推 |
| `merge_conflict` | 409 | 展示 `details.files` 与冲突两侧内容，请用户决定业务取舍，解决后 `git add` + `git commit` 再推 |
| `behind_target` | 409 | 目标线已有更新定稿：先跑一次 `prd push` 自动同步目标线，再重新预检索引与申请定稿 |
| `index_invalid` | 422 | `AGENTS.md` 项目索引不合格（版本已退回草稿）：按 `lastReason` 或 `index-check` 问题清单用 `project-index.mjs` 修复，补推一次再申请 |
| `maint_contaminated` | 409 | 维护线修订混入了其他系列的新定稿：回退到仅含本系列内容后再申请，修订不要合并 `main` |
| `state_changed` | 409 | 版本在你查看后发生了变动（`rev` 不一致）：**绝不去掉 `--expected-rev` 重试**，重新 `version review` 确认最新内容与 `rev` |
| `dirty_worktree` | 409 | 本地有未提交改动导致无法 `pull`：告知受影响文件，请用户决定先 `push`/存档或换独立目录拉取 |
| `unrelated_histories` / `checkout_failed` | 409 | 本地仓库与平台已有定稿历史无关或存在同名未跟踪文件：另建新目录 `prd pull` 后再合入资料，不强行覆盖 |
| `number_conflict` | 409 | 该版本编号已被占用（含已放弃版本，大小写不敏感）：换一个新编号重试 |
| `not_member` | 403 | 你不是该协同项目的成员（或已被移出）：请项目创建者在「成员」中添加 |
| `forbidden_role` | 403 | 角色权限不足（如非作者申请、非创建者审核/加人、普通成员管分享）：普通成员管分享按上方降级给预览链接，其余告知需要对应角色操作 |
| `repo_not_ready` / `repo_busy` | 409 | 仓库正在初始化或处理其他 Git 操作：稍后重试同一操作 |
| `push_rejected` | 409 | 服务端钩子拒绝推送：直接转述返回中的中文原因，严禁强推受保护分支 |
| `unsupported_project_kind` | 400 | 当前命令与项目类型不匹配：协同项目走 [collaboration.md](collaboration.md)，旧普通项目走 [legacy-upload.md](legacy-upload.md) |
| `collab_requires_new_client` | 409 | 说明命中了旧版 CLI：请改用本 Skill 内置 `scripts/prd.cjs`（不要用系统里的老版全局 `prd`） |

### C. 普通项目与通用类

| error_code | HTTP | 给用户的人话 + 下一步动作 |
|---|---|---|
| `not_owner` | 403 | 你不是该项目所有者（或管理员），无权修改；可换自己建的项目或联系创建者 |
| `not_found` | 404 | 对象不存在、跨部门无权查看该 `team` 项目，或传错了 ID（如把 `snapshot.id` 当成 `versionId`） |
| `name_conflict` | 409 | 名称已存在，或该账号已是成员：换名或告知已存在 |
| `repo_managed` | 409 | 这是 G-canvas 托管的仓库项目，请回到 G-canvas 中发布或操作，不能用普通上传写入 |
| `content_duplicate` | 409 | 内容与现有活跃快照完全一致：告知用户，如明确要新建可加 `--force-new` |
| `share_already_exists` | 409 | 已有活跃链接：跑 `share list` 取出复用；原地改密码用 `share password`，仅明确换链接并确认后才 `--rotate` |
| `share_not_found` | 404 | 尚未创建活跃分享链接：先执行 `share create` |
| `version_label_conflict` | 409 | 同方案下版本标签重复：换个标签重试 |
| `snapshot_archived` | 410 | 快照已归档，请选未归档版本操作 |
| `unknown_renderer` / `renderer_requirements_unmet` / `zip 根目录未发现 HTML 入口` | 400 | 按 [legacy-upload.md](legacy-upload.md) 的目录特征核对 `--renderer` 与根目录结构后重发 |
| `gateway_unavailable` / `authentication_unavailable` | 503 | 服务端暂时繁忙，稍后用同一个 `opId`（如有）重试 |
