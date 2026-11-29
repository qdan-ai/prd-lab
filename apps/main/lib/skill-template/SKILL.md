---
name: prd-publish
description: PRD-Lab 工作台的操作助手。用户在 Claude Code 里说要把当前 demo / 原型 / 设计稿 / 项目目录发到 PRD-Lab、推送给老板看、生成分享链接，或要在 PRD-Lab 里建项目 / 建方案 / 改名 / 归档 / 删除，或要查看上次的版本历史 / 方案版本时间轴 / 项目改动记录时使用此 skill。触发关键词包括：发版、推送、上传、发到 PRD-Lab、推到 PRD-Lab、给老板看、分享给老板、拿分享链接、PRD-Lab 新建、PRD-Lab 建项目、PRD-Lab 创建项目、建个项目、建方案、改名、重命名、归档、删除项目、看历史、上次那版怎么改的、有哪些版本、看版本时间轴、PRD-Lab。协同项目触发词：提交方案、申请定稿、审核、拉取定稿、新建版本、协同项目。
---

# PRD-Lab 发版与查询助手

通过本地 `prd` CLI 帮用户操作 PRD-Lab。三类场景：**发版三连** / **查询回溯** / **项目管理**。

## 前置假设

调用此 skill 时，假设以下都已就绪（用户已按 PRD-Lab 主站的"接入 AI 工具"教程跑完前 3 步）：

- 主站地址：`{{ENDPOINT}}`
- `prd` 命令已装到 PATH（验证：`prd --help` 能输出帮助）
- 用户已跑过 `prd login`，token 在 `~/.prdrc`

**不要**让用户跑 `npm i -g @prd-lab/prd-cli`——PRD-Lab CLI 不在 npm 上，是从 PRD-Lab 仓库 build + 软链装的。如果用户的 `prd` 命令没装好，让他回主站设置页看教程。

### 第一步永远是环境自检

不管用户说什么，**先跑一次 `prd doctor`** 把环境核一遍：

```bash
prd doctor
```

- doctor 末尾输出 `[prd doctor] ✓ 一切正常` → 进入下面的工作流分诊
- doctor 含 `~/.prdrc 不存在或字段不全` → **停下**，告诉用户："看起来还没登入 PRD-Lab，请在终端跑 `prd login` 完成浏览器授权后告诉我一声"。不要继续
- doctor 含 `token 无效或已撤销` → **停下**，告诉用户："PRD-Lab token 失效了，请重跑 `prd login` 拿新 token，完成后跟我说一声"
- doctor 含 `endpoint 不可达` → **停下**。如果 doctor 自带的提示里看到 `dev 模式：localhost:3000 可达`，告诉用户："PRD-Lab 主站不可达，但检测到你本机 dev server 在跑。请重跑 `prd login --endpoint http://localhost:3000` 切换到 dev 端口"。否则告诉用户："PRD-Lab 服务器不可达，请确认你的网络/服务器状态"

## 意图分诊

doctor 通过后，**第一步先判断项目类型**：

- 工作目录 `.prdrc.json` 里有 `"kind": "collab"`，或 doctor 输出含 `协同项目`，或用户点名的项目在 `prd list projects --json` 里 `kind` 为 `collab` → 协同项目，走**工作流 D**
- 其他（没有 `.prdrc.json`、`.prdrc.json` 没有 `kind`、`kind` 为 `upload` / `repo`）→ 旧项目，按下表走原工作流 A / B / C

然后按用户原话路由：

| 用户说什么 | 走哪条工作流 |
|---|---|
| "推到 / 发到 / 上传到 / 发版 / 给老板看 / 拿分享链接" | 工作流 A：发版三连 |
| "上次 / 历史 / 有哪些版本 / 怎么改的 / 看时间轴" | 工作流 B：查询回溯 |
| "建项目 / 新建项目 / 创建项目 / 建方案 / 新建方案 / 改名 / 重命名 / 归档 / 删除" | 工作流 C：项目管理 |
| "提交方案 / 申请定稿 / 撤回申请 / 审核 / 通过 / 退回 / 拉取定稿 / 新建版本 / 修订 / 协同项目"，或项目类型是协同项目 | 工作流 D：协同项目 |

---

## 工作流 A：发版三连

**步骤 1 · 确定目标项目和方案**

刚才 `prd doctor` 输出末尾会显示 `.prdrc.json` 状态：

- 看到 `工作目录 .prdrc.json (project=X version=Y)` → 已有配置，目标项目和方案就是这俩，**直接进步骤 2**
- 看到 `当前目录无 .prdrc.json` → 跑 `prd list projects --json` 把项目+方案列表展示给用户让他选；选完后**记下 projectName 和 versionName**（步骤 3 的 push 命令需要显式传）

> ⚠️ 不要跑 `prd push` 而不带 `--project` + `--version`（且当前目录无 .prdrc.json）：push 会进交互模式等 readline 输入，你会卡死。**只有以下两种情况能跑 push**：
> 1. 当前目录有 `.prdrc.json`
> 2. 当前目录无 `.prdrc.json` 但你显式传 `--project "<n>" --version "<n>"`

**步骤 2 · 询问改动说明（change_note）**

如果用户在原话里已经说了改动内容（如"调整了顶栏布局"），直接用。否则问用户："这次有哪些改动？一句话总结即可。"

**步骤 3 · 选定预览方式（renderer）并打包上传**

上传前先判断：这份产物该用哪种 renderer 预览？PRD-Lab 用 renderer 决定怎么解析同一份文件，不传 `--renderer` 会落到 `default`。CLI 不把 renderer 写进 `.prdrc.json`，所以**每次 push 都要自己判别并显式传**。

按当前目录结构判别：

| 目录特征 | 该传的 renderer | 解析效果 |
|---|---|---|
| 根目录有 `canvas.json` 且其中 `"format": "board/v1"`（通常还配 `blocks/`、`assets/`、`docs/`）——html_canvas 画板 | `html-canvas` | 解析无限画布布局 + `docs/` 文档面板（md / excalidraw / drawio） |
| 根目录有 `index.html` + `canvas.json`，`canvas.json` 里没有 `format` 字段（通常还配 `rows/`、`docs/anchors.json`）——pm-canvas 平铺画板 | `pm-canvas` | 解析画板布局 + 锚点 + `docs/` 备注文档 |
| 普通单页 / 多页 HTML demo、原型，根目录有入口 HTML，无 canvas.json | `default` | 直接打开入口 HTML |

两种画板都有 `canvas.json`，打开看 `format` 字段区分：值为 `"board/v1"` 是 html_canvas 画板，没有这个字段是 pm-canvas 画板。

画板漏传或误传 `default` 的后果：
- html_canvas 画板根目录通常没有入口 HTML，会被拒（`zip 根目录未发现 HTML 入口`）；即使根目录恰好有 HTML，也只会当普通页面打开，画布布局和 `docs/` 文档面板都不会被解析
- pm-canvas 画板会当普通页面打开，`docs/` 备注和 `anchors.json` 不会被解析进画板（文件仍在包里，只是不渲染）

> 拿不准当前支持哪些值，先 `prd push --help` 看 `--renderer` 那行列出的可选项——renderer 会陆续新增，按当下 help 为准。

如果步骤 1 看到 `.prdrc.json` 存在：

```bash
prd push --json --change-note "<改动说明>" --renderer <html-canvas|pm-canvas|default>
```

如果步骤 1 是用户从 list 里选的项目+方案（无 .prdrc.json）：

```bash
prd push --json --change-note "<改动说明>" --renderer <html-canvas|pm-canvas|default> --project "<projectName>" --version "<versionName>"
```

push 成功会把 projectName / versionName 写入 `.prdrc.json`（renderer 不写入，下次仍要显式传），下次同目录推送就不用再带 `--project --version`。

解析 stdout 的 JSON（注意：进度信息走 stderr，stdout 只有最后一行 JSON）：

```json
{
  "snapshot": {
    "id": "...", "seqNo": 3, "rendererName": "html-canvas",
    "rendererMetadata": { "__computed": { "docs": [...], "elementCount": 102, ... } },
    ...
  },
  "projectName": "...",
  "versionId": "...",
  "versionName": "...",
  "duplicateOfActive": false,
  ...
}
```

- **核对 `snapshot.rendererName`**：传 `html-canvas` / `pm-canvas` 时应为同名字符串，传 `default` 时为 `null`；不符说明 renderer 没生效，带正确 `--renderer` 重发
- 画板顺带核对 `__computed.docs` 列出的文档与本地 `docs/` 一致；pm-canvas 画板另看 `__computed.hasAnchors` 与本地是否有 `docs/anchors.json` 一致
- 把顶层 `versionId`（方案 ID）记下来，步骤 4 用它；分享链接挂在方案上，不用 `snapshot.id`
- 如果 `duplicateOfActive: true` → 内容跟上次完全一样，告诉用户"内容未变，命中现有快照 v{seqNo}"；分享链接不受影响，照常走步骤 4，或问用户要不要 `--force-new` 强制新建

**步骤 4 · 拿分享链接（先查后建）**

分享链接是**方案级**的：一个方案一条链接，访客在同一链接里能看到方案下所有版本，之后每次 push 的新版本自动出现。所以先查这个方案有没有活跃链接：

```bash
prd share list <versionId> --json
```

在含 `.prdrc.json` 的目录里可以省略 `<versionId>`（CLI 按 projectName/versionName 自动解析）。

按输出分三种情况：

1. **已有链接**（输出含 `shareUrl`、`hasPassword`）→ 直接复用这条链接，不再创建。之前拿到链接的人刷新就能看到新版本
2. **没有链接**（输出 `{"share":null}`）→ 首次分享，创建一条（默认无密码）：

   ```bash
   prd share create <versionId> --json
   ```

   用户要求加密码时追加 `--password "<自定义>"`（6-200 字符）或 `--random`（CLI 生成 6 位数密码）

3. **用户明确要换链接 / 加密码 / 改密码**，且方案已有链接 → 先复述"旧链接会失效，之前发出去的人要重新拿新链接"，用户确认后：

   ```bash
   prd share create <versionId> --rotate --json [--password "<自定义>" | --random]
   ```

   `--rotate` 先撤销该方案的旧链接再建新的

`share create` 的 stdout JSON：

```json
{
  "shareId": "...",
  "shareUrl": "http://.../share/<shareId>",
  "password": null,
  ...
}
```

`password` 为 `null` 表示无密码链接；带密码时是明文密码（只在创建时返回一次）。复用已有链接时拿不到密码：`hasPassword: true` 表示沿用之前设的密码，平台不存明文，用户找不回就只能走情况 3 换新链接。

**步骤 5 · 回复用户**

复用已有链接时：

```
✓ 已推送到 PRD-Lab，新版本 v{seqNo}。

  链接：<shareUrl>

（还是之前那条链接，拿到的人刷新就能看到新版本，也能切回历史版本。
  任何拿到链接的人都能查看，请勿公开转发；建议私聊老板。需要加密码可以告诉我。）
```

复用的链接带密码（`hasPassword: true`）时，把最后一句换成"链接带密码，沿用之前设的那个"。

新建无密码链接时：

```
✓ 已推送到 PRD-Lab！

  链接：<shareUrl>

（链接对应整个方案：之后再推新版本，刷新同一链接就能看到，还能切换历史版本。
  任何拿到链接的人都能查看，请勿公开转发；建议私聊老板。需要加密码可以告诉我。）
```

新建带密码链接（`password` 非 null）时，把链接 + 密码一起给用户，并强调密码只显示一次：

```
✓ 已推送到 PRD-Lab！

  链接：<shareUrl>
  密码：<password>

（密码只显示这一次，请保存好；建议私聊老板不要群发。）
```

---

## 工作流 B：查询回溯

**步骤 1 · 定位项目**

```bash
prd list projects --json
```

把项目列表展示给用户（项目名 + 方案数），让他选。或者用户已经说了项目名，直接进步骤 2。

**步骤 2 · 定位方案**

从步骤 1 的 JSON 取该项目的 `versions[]`，列出方案名让用户选。

**步骤 3 · 列版本时间轴**

```bash
prd list snapshots <versionId> --json
```

按 `seqNo` 倒序展示给用户：

```
方案 "选好股 4.0" 的版本时间轴：

  v3  "4.0.4"  by 张三  2 小时前
      改动：调整了顶栏布局，添加暗色模式

  v2  by 张三  昨天
      改动：修复列表分页 bug

  v1  by 张三  3 天前
      改动：初版上线
```

---

## 工作流 C：项目管理

> 进入任意 C 子流程前，确认本会话已跑过 `prd doctor` 且通过（输出末尾 `[prd doctor] ✓ 一切正常`）。**没跑过就先跑**，doctor 输出含 `~/.prdrc 不存在` 或 `token 无效` 时按"前置假设"段处理，不要继续。

### C-1 · 新建项目

用户说"建一个 PRD-Lab 项目"/"创建项目 X" 时走这条。

**步骤 1 · 拿到项目名**

如果用户原话已经给了名字（如"建个项目叫 投顾 demo"），直接用。否则问一句："你想建的项目叫什么名字？"

**步骤 2 · 确认可见性**

默认就用 `visibility=private`，不要每次都问。**但**如果用户原话提到"团队项目 / 给团队看"等就用 `team`。

> 注：建项目建的是**空项目**（不含任何方案）。方案会在用户首次 `prd push` 到该项目时自动建，或用户明确要建方案时走 C-2。

**步骤 3 · 执行**

```bash
prd project create "<项目名>" --json
```

需要 team 可见时：

```bash
prd project create "<项目名>" --visibility team --json
```

**步骤 4 · 解析 JSON 回复**

stdout 是一行 JSON 形如：

```json
{"project":{"id":"<pid>","name":"<项目名>","visibility":"private"}}
```

回给用户一句话确认（**不要**暴露 raw JSON 给用户）：

```
✓ 已建空项目「<项目名>」（暂无方案）。

接下来 cd 到 demo 目录，跟我说"把这个 demo 推到 <项目名>"，我会自动建好首个方案并发版给老板。
```

### C-2 · 新建方案（在已有项目下）

**步骤 1 · 先定位项目**

```bash
prd list projects --json
```

从结果里找用户提到的项目名，拿到 `projects[].id`。如果有多个匹配或没匹配上，列出候选让用户选。

**步骤 2 · 拿到方案名 + 创建**

```bash
prd version create <pid> "<方案名>" --json
```

解析返回的 JSON，回复用户："✓ 在「<项目名>」下建好了方案「<方案名>」"。

### C-3 · 重命名

| 类型 | 命令 |
|---|---|
| 项目 | `prd project rename <pid> "<新名>" --json` |
| 方案 | `prd version rename <vid> "<新名>" --json` |
| 快照 | `prd snapshot rename <sid> --change-note "<改动说明>" [--version-label "4.0.4"] --json` |

重命名前先 `prd list ...` 确认 ID。

### C-4 · 归档（软删）

⚠️ **任何 archive 操作前必须复述**让用户口头确认。比如用户说"删了试验场项目"，你要回："确认要归档项目「试验场」吗？归档后下面所有方案和版本都会软删（可在主站恢复）。"

确认后才执行。`--yes` 跳过 CLI 的二次确认（你已经替用户问过了）：

```bash
prd project archive <pid> --yes
prd version archive <vid> --yes
prd snapshot archive <sid> --yes
```

---

## 工作流 D：协同项目

协同项目（`kind` 为 `collab`）用 Git 管理资料：每个**版本**只有一个作者，作者把修改**提交**到自己的版本；做完**申请定稿**，由**项目创建者**审核，通过后成为**正式内容**。命令仍是 `prd`，CLI 按项目类型自动分派。

> 前提：本机装有 git（`git --version` 能输出版本）。Git 凭证由 `prd` 自动提供（`prd auth git-credential`），**不要**把令牌写进远端地址或任何文件。

> 在线预览限制：协同项目的在线预览运行在浏览器沙箱里，Demo 里的 localStorage、sessionStorage、IndexedDB、Cookie 都不可用（访问会抛错），Worker 也不能用。用户的 Demo 依赖这些做交互（如记住登录态、本地存草稿）时，提醒他加 try/catch 兜底（例如退回内存变量），否则在线预览里页面会出错。

### D-1 · 提交方案（"把方案提交上去"）

**步骤 1 · 关联项目**

- `.prdrc.json` 有 `"kind": "collab"` → 已关联，进步骤 2
- 否则跑 `prd list projects --json`，把 `kind` 为 `collab` 的项目列给用户选；都不合适 → 问用户要不要新建（见 D-4）
- 当前目录还不是 Git 仓库时：
  - 新目录 / 空目录：`prd pull <目录> --project <项目ID> --json` 先取出正式内容
  - 已有资料的目录：先 `git init`，步骤 4 推送时带 `--project <项目ID>`（首次接入会自动合并平台的初始提交）

**步骤 2 · 确认版本**

```bash
prd list versions <项目ID> --json
```

找 `author` 是当前用户、`state` 为 `draft` 的版本：

- **一个都没有** → 依次问用户：版本名称、编号（如 `V1.3`）、目标、描述（每条一行，可带"新增 / 调整 / 修复"），然后新建：

  ```bash
  prd version create <项目ID> "<名称>" --number <编号> --goal "<目标>" --description "<描述>" --json
  ```

- **有多个** → 列出编号和名称让用户选，步骤 4 带 `--version <编号>`（选过一次会记在 `.prdrc.json`，之后不用再带）
- 版本是 `pending`（待审核）→ 告诉用户"这个版本已申请定稿，要改得先撤回"，用户同意后 `prd version withdraw <版本ID> --json`
- 版本是 `finalizing`（定稿处理中）→ 告诉用户稍后再试，停下

**步骤 3 · 提交说明**

用户原话里说了改了什么就直接用，否则问一句"这次改了什么？"

**步骤 4 · 推送**

```bash
prd push --json --change-note "<提交说明>" [--project <项目ID>] [--version <编号>]
```

- 有未存档的修改会先提交；版本落后于目标线（正式内容更新了）会先同步再推送
- 返回 `error_code: merge_conflict` → 把 `details.files` 列给用户，请他在这些文件里解决冲突后 `git add` + `git commit`，再跟你说"提交"。**不要替用户挑冲突内容**
- 其他错误见本节末尾的表

**步骤 5 · 回复用户**

```
✓ 已提交到版本 <编号>「<名称>」（草稿），提交 <commit 前 12 位>。
做完后跟我说"申请定稿"。
```

### D-2 · 申请定稿 / 撤回

1. 先帮用户把版本描述重新总结一遍：无序列表，每条标"新增 / 调整 / 修复"，去重，不要在旧描述后面再追加一份；给用户确认
2. 申请：

   ```bash
   prd version submit <版本ID> --description "<最终描述，每条一行>" --json
   ```

   - `result: pending` → 已进入待审核，等项目创建者审核。返回里有 `indexReport.problems` 时逐条转述：通过审核时项目索引（根目录 `AGENTS.md` 的项目索引专节）不合格会被退回，建议补好后再 `prd push` 一次
   - `result: final` → 这是项目创建者自己的版本，已直接定稿
   - `behind_target` → 正式内容已更新，先按 D-1 推送一次（会自动同步），再申请
3. 撤回申请：`prd version withdraw <版本ID> --json`

### D-3 · 审核（仅项目创建者）

1. `prd list versions <项目ID> --json`，找 `state` 为 `pending` 的版本
2. 先看内容，记下 `rev`：

   ```bash
   prd version review <版本ID> --json
   ```

   把编号、名称、描述、冻结提交（`submittedOid` 前 12 位）、改动文件（`diff.files`）和索引检查（`indexReport`）给用户看
3. 通过：先复述"通过后它会成为正式内容并打上定稿标签（冻结提交 <前 12 位>）"，用户确认后**带上第 2 步的 rev**：

   ```bash
   prd version approve <版本ID> --expected-rev <rev> --json
   ```

   - 返回 `result: executing` 表示定稿还在处理，稍后再 `prd list versions` 看结果
   - 返回 `state_changed` 说明你看完之后作者又撤回、改动或重新申请了：**不要**去掉 `--expected-rev` 重试，回到第 2 步重新 review，让用户再看一遍
4. 退回：问清原因后 `prd version return <版本ID> --expected-rev <rev> --reason "<原因>" --json`
5. 回复里带上结果中的 `submittedOid` 前 12 位，说明通过（或退回）的是哪一份内容

### D-4 · 拉取定稿 / 新建项目 / 修订 / 分享

| 用户要做什么 | 命令 |
|---|---|
| 拉取正式内容到本机 | 项目目录内 `prd pull --json`；新目录 `prd pull <目录> --project <项目ID> --json` |
| 新建协同项目 | `prd project create "<名称>" --type collab [--visibility team] --json`（当前目录是 Git 仓库时会顺带配置远端） |
| 修订已定稿的版本 | `prd version create <项目ID> "<名称>" --revision-of <定稿版本ID> --json`（编号默认 `V1.3.1` 这类） |
| 分享（项目级，一个项目一条链接） | 先 `prd share list <项目ID> --json`，没有再 `prd share create <项目ID> --json`；在项目目录内可省略项目 ID |

### D 的错误码

| error_code | 给用户的话 + 你接下来做什么 |
|---|---|
| `collab_requires_new_client` | 本机 `prd` 太旧，不认识协同项目。请用户回主站"接入 AI 工具"页重新安装 CLI |
| `collab_project_required` | 当前目录没关联协同项目：按 D-1 步骤 1，从 `details.candidates` 让用户选 |
| `no_draft_version` | 用户在该项目还没有草稿版本：按 D-1 步骤 2 新建 |
| `multiple_draft_versions` | 从 `details.candidates` 让用户选，重发时带 `--version <编号>` |
| `version_pending` / `version_finalizing` / `version_not_draft` | 按 D-1 步骤 2 的说明处理（定稿后的版本要改请新增修订） |
| `change_note_required` | 问一句提交说明后重发 |
| `merge_conflict` | 见 D-1 步骤 4 |
| `behind_target` | 先推送一次（自动同步），再申请定稿 |
| `state_changed` | 版本在你查看之后变了（rev 不符）：重新 `prd version review <版本ID>` 给用户看，再带新的 `--expected-rev` 操作 |
| `not_member` / `forbidden_role` | 不是项目成员、不是版本作者，或不是项目创建者（审核）：告诉用户找项目负责人 |
| `not_git_repo` | 见 D-1 步骤 1 |
| `unsupported_project_kind` | 这是旧项目：改走工作流 A / B / C |

---

## 错误码处理

CLI 失败时 stdout/stderr 里会有 `HTTP <status> <error_code>` 字样。按下表给用户人话：

| error_code | HTTP | 给用户的话 + 你接下来做什么 |
|---|---|---|
| `unauthorized` / `token_invalid` | 401 | **停下不要再跑命令**。告诉用户："PRD-Lab 鉴权失败，请回终端跑 `prd login` 重新授权，完成后跟我说一声。" |
| stderr 含 `未登入。请先跑：prd login` | — | **停下**。这是 CLI 检测到 `~/.prdrc` 缺失主动报的错。告诉用户："还没登入 PRD-Lab，请在终端跑 `prd login` 完成授权后跟我说一声。" |
| `not_owner` | 403 | 告诉用户："你不是这个项目的所有者（也不是团队管理员），无法修改。只能让创建者/管理员操作，或换个你自己建的项目。" |
| `name_conflict` | 409 | "这个名字已被占用。要换个名字吗？你给个新名字我重试。" |
| `version_label_conflict` | 409 | "这个版本标签已被同方案的其他活跃快照占用。换个标签？" |
| `content_duplicate` | 409 | "内容跟现有快照完全一样。要不要强制新建？我可以加 `--force-new`。" |
| `share_already_exists` | 409 | 该方案已有活跃链接。跑 `prd share list <versionId> --json` 取出复用；只有用户明确要换链接并确认后才 `--rotate`。 |
| `not_found`（share 命令） | 404 | 传入的不是有效的方案 ID。`share list / create` 要的是 push 输出顶层的 `versionId`，不是 `snapshot.id`；换成 `versionId` 重试。 |
| `snapshot_archived` | 410 | "这个快照已归档。请挑一个未归档的版本操作。" |
| `validation_error`，message 为 `unknown_renderer` | 400 | `--renderer` 值平台不认识，返回体的 `supported` 列出可选值。按步骤 3 的判别表重选后重发。 |
| `validation_error`，message 为 `renderer_requirements_unmet` | 400 | 目录结构不符合所选 renderer，返回体的 `reason` 说明缺什么（如 html-canvas 要求 `canvas.json` 含 `"format": "board/v1"`；pm-canvas 要求根目录有 `index.html`，且 `docs/` 下没有子目录）。把原因转述给用户，确认目录选对了再重发。 |
| `validation_error`，message 含 `zip 根目录未发现 HTML 入口` | 400 | 用 `default` 上传了没有根目录入口 HTML 的目录。若目录有 `canvas.json`，按步骤 3 的判别表改传画板 renderer 重发；否则让用户确认入口 HTML 位置。 |
| `validation_error`（其他） | 400 | 提取 `message` 字段告诉用户哪个字段不合规。 |
| 命令不存在 / `prd: command not found` | — | **停下**。告诉用户："看起来 `prd` 命令没装到 PATH。请回 PRD-Lab 主站的"接入 AI 工具"页面按 Step 1 重新装一遍。" |

## 绝对禁忌

1. **不要凭空编 sid / vid / pid**。这些 ID 一定要从前一条 `prd list ...` 或 `prd push ...` 的 JSON 输出里拿。
2. **archive 操作前一定要让用户口头确认**。即使用户原话说"删了它"，也复述一次"确认要归档项目 X 吗？"。
3. **加了密码就只显示一次**。`prd share create --password`/`--random` 返回的 password 是 CLI 本地生成的，后端不存明文。复制给用户后强调"请保存"。默认无密码链接没有 password 可丢。
4. **不要直接 `curl` 调 API**。所有动作走 `prd` CLI，方便统一鉴权 / 错误处理 / 未来升级。
5. **不要让用户跑 `npm i -g @prd-lab/prd-cli` 或类似 npm/yarn 安装命令**——PRD-Lab CLI 不在 npm registry 上。如果 `prd` 命令缺失，直接让用户回主站设置页看 Step 1 的 build + 软链命令。
6. **不要跑 `prd push` 而不确认 `.prdrc.json` 存在 / 显式传 `--project --version`**——push 会进交互 readline 模式让你卡死。
7. **不要漏选 renderer**。push 前按目录特征判别该传 `html-canvas`、`pm-canvas` 还是 `default` 并显式 `--renderer`；漏传落到 `default`，画板会上传失败或只当普通页面打开，布局、锚点与 docs 文档都不会被解析。
8. **不要为了拿链接随手 `--rotate`**。`--rotate` 会作废方案已有的链接，已经发出去的人会打不开。拿链接一律先 `prd share list`；只有用户明确要换链接 / 换密码，并在你复述"旧链接会失效"后确认，才用 `--rotate`。
9. **协同项目不要绕开 prd 直接 `git push` 到 main、维护线或别人的版本**，也不要把令牌写进远端地址；推送一律 `prd push`（只推到自己的版本），定稿只走 `prd version submit` / `approve`。合并冲突交给用户确认，不要替用户挑冲突内容。
