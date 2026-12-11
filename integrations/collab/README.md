# PRD-Lab 协同项目 · 工具接入说明

> 读者：要把 PRD-Lab 协同项目接进自己工具的开发者（如 G-canvas、PM Studio 等画板与原型工具）。
> 适用：PRD-Lab v0.5 协同项目，接口契约版本 `contractVersion = 1`。
> 配套：同目录 [`quickstart.mjs`](quickstart.mjs) 是可直接运行的完整示例（只用 Node 内置能力和系统 git），本文每个流程都能在里面找到对应代码。

## 0. 一分钟看懂

- **两条通道，一枚令牌**：HTTP 接口管业务（项目、版本、审核、成员、分享），Git 管内容（文件和历史）。两边都用同一枚个人令牌 `prd_…`。
- **一个协同项目 = 一个 Git 仓库**。每个版本有自己的分支（版本信息里的 `branch`，形如 `refs/heads/versions/<版本ID>`），由平台在建版本时创建；版本作者往这条分支推内容。
- **定稿由平台做**：创建者通过后，平台把版本内容推进正式线（`main`，修订可能走维护线），并打附注标签 `release/<编号>`。工具不推 `main`、不推标签，定稿后拉回来即可。
- **工具只需要做四件事**：拿令牌 → 调 HTTP 建项目、建版本 → 用 git 推内容到版本分支 → 调 HTTP 申请定稿，然后拉回正式内容。

| 步骤 | 通道 | 调用 | 得到 |
|---|---|---|---|
| 0 能力探测 | HTTP（不需登录） | `GET /api/collab/v1` | 授权地址、Git 地址前缀、各项上限 |
| 1 授权 | 浏览器 | `/cli/auth?app=<工具名>&cb=…&state=…` | 令牌 `prd_…` |
| 2 建项目 | HTTP | `POST /api/collab/v1/projects` | 项目与 `gitUrl` |
| 3 建版本 | HTTP | `POST /api/collab/v1/projects/:pid/versions` | 版本与 `branch` |
| 4 推内容 | git push | 推到自己草稿版本的 `branch` | 版本内容更新 |
| 5 申请定稿 | HTTP | 先 `GET …/versions/:vid/index-check` 预检，再 `POST …/versions/:vid/submit` | 创建者自己的版本直接定稿；其他人的进入待审核，等创建者通过 |
| 6 拉正式内容 | git fetch | `git fetch origin main --tags` | 正式内容与标签 `release/<编号>` |

## 1. 准备

| 项 | 说明 |
|---|---|
| 主站地址 | 下文记为 `<主站>`，如 `http://prd-lab.example.com` |
| 能力探测 | `GET <主站>/api/collab/v1`，**不需要登录**。返回 200 表示支持协同项目；404 表示服务端没开启（这时其他协同接口和 Git 地址也都是 404） |
| Git | 工具要能执行 git 的 clone / fetch / commit / push（Smart HTTP）。调用系统 git、随安装包带的 git 都可以；纯 JS 实现（如 isomorphic-git）理论上可用，未验证 |
| 账号 | 用户要有 PRD-Lab 账号并设置过个人密码（共享密码账号不能签令牌，也不能建协同项目） |

能力探测的响应：

```json
{
  "contractVersion": 1,
  "apiPrefix": "/api/collab/v1",
  "gitUrlPrefix": "<主站>/git",
  "authorizeUrl": "<主站>/cli/auth",
  "limits": {
    "projectName": 128, "versionNumber": 128, "versionName": 255, "goal": 5000,
    "descriptionItems": 200, "descriptionText": 2000, "returnReason": 2000,
    "maxPushBytes": 104857600, "pushTimeoutSeconds": 600
  }
}
```

`limits` 里的长度按字符数计；工具可以用它在本地先拦住超长输入，`maxPushBytes` 是单次 git push 的上限。

## 2. 授权：拿到个人令牌

PRD-Lab 用「浏览器授权 + 本机回调」发令牌，工具不接触用户密码。

1. 工具在本机 `127.0.0.1` 上起一个临时 HTTP 服务（随机端口），生成一个随机 `state`。
2. 用系统浏览器打开（`authorizeUrl` 来自能力探测）：

   ```text
   <authorizeUrl>?cb=http://127.0.0.1:<端口>/callback&state=<state>&app=<工具名>&client=<机器名>
   ```

3. 用户在浏览器里登录（已登录则跳过），看到「授权「<工具名>」访问 PRD-Lab」，点「授权并返回「<工具名>」」。浏览器跳到 `http://127.0.0.1:<端口>/callback?token=prd_…&state=<state>`。
4. 工具核对 `state` 一致后保存令牌，关掉临时服务，用 `GET <主站>/api/v1/me` 验证一次，拿到 `id`、`name`。

| 参数 | 要求 |
|---|---|
| `cb` | 必填。主机只能是 `127.0.0.1` 或 `localhost`，路径自定 |
| `state` | 必填。随机值，回调时原样带回；不一致的回调直接丢弃 |
| `app` | 建议必填。工具名（最多 40 字），授权页按它显示；不传时页面按 `prd` 命令行显示 |
| `client` | 选填。机器名，令牌在用户「设置 → 令牌」里显示为 `<工具名> on <机器名>`，方便用户认出和撤销 |

令牌使用要点：

- 令牌只在授权回调里出现一次，PRD-Lab 只存哈希。请存进系统钥匙串，或权限 0600 的文件；不要写进日志、Git 远端地址或命令行参数。
- 任何请求收到 **401**，说明令牌已失效（被撤销、账号被停用），删掉本地令牌，重新走授权。
- 用户在网页「设置 → 令牌」里可以撤销；工具的「退出登录」只需删本地令牌。

## 3. HTTP 调用约定

- 接口前缀 `<主站>/api/collab/v1`；请求头 `Authorization: Bearer prd_…`；有请求体时 `Content-Type: application/json`。
- 成功响应都带 `contractVersion`（当前为 1）。
- 失败响应统一为 `{ "error_code": "…", "message": "…", "details": { … } }`，`message` 是可直接展示给用户的中文（个别校验错误为英文短语）。按 `error_code` 分支处理，见第 8 节。
- 防出错的三个字段（都由工具生成或回传，强烈建议照做）：

| 字段 | 用在哪 | 作用 |
|---|---|---|
| `requestId` | 建项目 | 网络超时后用同一个值重发，不会建出第二个项目。格式：1–64 位 `A-Z a-z 0-9 _ . : -`，建议 UUID |
| `opId` | 申请定稿、通过 | 同上，重发同一个 `opId` 得到第一次的结果，不会重复定稿 |
| `expectedRev` | 改版本信息、申请、通过、退回（必填）；撤回、放弃、恢复（选填） | 填你最后一次读到的版本 `rev`。别人在你之后改过版本时返回 409 `state_changed`，重新读取后再决定 |

### 主要对象

**项目** `project`

| 字段 | 说明 |
|---|---|
| `id` | 项目 ID（UUID） |
| `name` / `visibility` | 名称；`private`（仅成员）或 `team`（站内可读范围跟随项目所属部门与用户团队可见范围配置：同部门、授权可见部门、全部部门、站点管理员及协作成员；新建项目时自动固化创建者当前部门，无需客户端额外传参） |
| `myRole` | 我在本项目的角色：`lead`（创建者）/ `admin` / `member`；不是成员为 `null` |
| `repoStatus` | `initializing` / `ready` / `failed`。只有 `ready` 才能建版本、推送 |
| `gitUrl` | Git 远端地址，只有成员能拿到 |
| `official` | 最近一次定稿：`{ versionId, number, name, finalizedAt, commitOid }`，还没有定稿为 `null` |
| `systemVersionId` | 内部用，工具用不到（分享请用 6.10 的项目级接口） |

**版本卡片** `version`

| 字段 | 说明 |
|---|---|
| `id` | 版本 ID |
| `branch` | 版本分支完整引用名 `refs/heads/versions/<id>`，推送就推到这里 |
| `number` / `name` / `goal` | 编号（如 `V1.2`，创建后不能改）、名称、目标 |
| `description` | 描述，列表：`[{ kind?: "新增" \| "调整" \| "修复", text }]`；网页还会把 `text` 开头的「XX：」显示成标签 |
| `kind` / `seriesId` / `sourceFinalId` | `primary` 主版本 / `revision` 修订；修订属于哪个系列、从哪个定稿起步 |
| `state` | `draft` 草稿 / `pending` 待审核 / `finalizing` 定稿处理中 / `final` 定稿 / `abandoned` 已放弃 |
| `author` | `{ id, name }` |
| `headOid` | 草稿 = 分支最新提交；待审核 = 申请时冻结的提交；定稿 = 定稿提交 |
| `hasContent` | 是否已经推过内容 |
| `behindTarget` | 是否落后于目标线（需要先同步才能定稿），见 6.7 |
| `lastReason` | 最近一次被退回或定稿失败的原因 |
| `tagName` / `finalizedAt` | 定稿后的标签名（如 `release/V1.2`）与时间 |
| `rev` | 版本修订号，每次状态或信息变化 +1，用于 `expectedRev` |

字段只会增加不会删除或改名，工具请忽略不认识的字段。

## 4. 用 Git 传内容

### 4.1 让 git 带上令牌

推荐每次调用 git 时通过环境变量注入请求头（git 2.31+），令牌不落盘、不出现在命令行和远端地址里：

```bash
GIT_CONFIG_COUNT=1 \
GIT_CONFIG_KEY_0="http.<gitUrlPrefix>/.extraHeader" \
GIT_CONFIG_VALUE_0="Authorization: Bearer $PRDLAB_TOKEN" \
GIT_TERMINAL_PROMPT=0 \
git clone <gitUrl> work
```

`http.<gitUrlPrefix>/.extraHeader` 只对 PRD-Lab 的 Git 地址生效，不会把令牌发给别的远端。也可以用 Basic 认证（用户名任意，密码填令牌），通过 git 凭证助手提供；`prd` 命令行用的就是凭证助手。

### 4.2 分支规则

| 引用 | 谁能写 |
|---|---|
| 版本分支 `refs/heads/versions/<版本ID>` | 平台建版本时创建；之后**只有该版本作者、且版本是草稿时**能推（允许强推）。不能删除，推送不能新建 |
| `refs/heads/main` | 只有平台（定稿时）写 |
| `refs/heads/maint/<系列ID>` | 只有平台（修订定稿时）写 |
| `refs/tags/release/<编号>` | 只有平台（定稿时）写，附注标签，不改不删 |
| 其他任何分支或标签 | 一律拒绝 |

一次推送里只要有一条引用不合规，整次推送都被拒绝，拒绝原因是中文，并给出正确的命令。所以**不要用 `git push --all`、`--tags` 或 `--mirror`**，只推一条：

```bash
git push origin HEAD:<branch>      # branch 取自版本信息，如 refs/heads/versions/<版本ID>
```

### 4.3 常用命令

```bash
# 首次：clone（会拿到 main 和所有版本分支）
git clone <gitUrl> work && cd work

# 切到某个版本分支上工作（branch 去掉 refs/heads/ 前缀）
git checkout -B work origin/versions/<版本ID>

# 改文件、提交、推送
git add -A && git commit -m "补充登录流程"
git push origin HEAD:refs/heads/versions/<版本ID>

# 拉回正式内容和定稿标签
git fetch origin main --tags
```

### 4.4 限制

- 单次推送上限与超时见能力探测的 `limits.maxPushBytes`、`limits.pushTimeoutSeconds`（默认 100 MB、10 分钟）。
- 版本在待审核、定稿处理中、定稿、已放弃时，推送被拒；待审核的版本先撤回再推。
- 同一项目的 Git 写操作会排队，排不上时返回「项目繁忙」，稍后重试即可。
- 推上来的内容会被成员（以及有分享链接的访客）看到。工具若有不该公开的资料（如讨论、内部笔记），请在推送前排除；过滤后的文件树是一个新提交，不能复用本地原提交。

## 5. 项目索引 AGENTS.md

定稿前，版本根目录必须有 `AGENTS.md`，里面有一节合格的「项目索引」，供 Agent 和访客按顺序读资料。

- **什么时候检查**：普通推送不检查；**申请定稿时只提示**（响应里的 `indexReport`）；**通过定稿时不合格会失败**（422 `index_invalid`），版本退回草稿。创建者自己的版本申请即定稿，所以申请时就会按「通过」检查。
- **申请前先预检**：推送后调 `GET /versions/:vid/index-check`，返回 `{ commitOid, indexReport }`，检查的就是这个版本当前的提交。`indexReport.ok` 为 `false` 时把 `problems[].message` 给用户看，补好再推。
- **怎么写**：`AGENTS.md` 里其他内容随意，工具只维护下面这一节（两行注释标记之间）。标记重复或顺序错乱时，不要自动修改，交给用户处理。

````markdown
<!-- prdlab:project-index:v1:begin -->
## 项目索引

```json prdlab-index
{
  "format": "prdlab-index/1",
  "projectId": "<项目ID>",
  "introduction": "会员积分商城：用户用积分兑换商品",
  "workGoal": "V1.0 完成兑换主流程与订单页",
  "documents": [{ "path": "docs/需求说明.md", "title": "需求说明" }],
  "demos": [{ "path": "demo/index.html", "title": "兑换流程 Demo" }],
  "readingOrder": ["docs/需求说明.md", "demo/index.html"],
  "constraints": []
}
```
<!-- prdlab:project-index:v1:end -->
````

| 规则 | 说明 |
|---|---|
| 必填非空 | `projectId`、`introduction`、`workGoal`、`documents`（至少一项）、`readingOrder`（至少一项） |
| 可为空数组 | `demos`、`constraints`（`constraints` 必须是字符串数组） |
| 可省略 | `versionId`。建议省略：几个版本并行时都改这一行，同步时会冲突。写了就必须是字符串 |
| 路径 | 相对仓库根目录，大小写精确，文件必须存在；不能以 `/` 开头，不能有 `..`、`\` |
| 阅读顺序 | `readingOrder` 只能引用 `documents` 或 `demos` 里出现过的路径 |

## 6. 典型流程

下面每个流程都对应 `quickstart.mjs` 里的一个步骤。

### 6.1 新建项目，上传第一版

```http
POST /api/collab/v1/projects
{ "name": "会员积分商城", "visibility": "private", "requestId": "<UUID>" }
→ 201 { project }   （同一 requestId 重发 → 200，返回同一个项目）
```

- 项目名 1–128 字；与站内现有项目重名返回 409 `name_conflict`。
- 返回时仓库通常已经 `ready`；若是 `initializing`，稍后 `GET /projects/:pid` 再看；`failed` 时可以 `POST /projects/:pid/init` 重试（仅创建者，且项目还没有任何版本）。

```http
POST /api/collab/v1/projects/:pid/versions
{ "name": "兑换主流程", "number": "V1.0", "goal": "完成兑换与订单页",
  "description": [{ "kind": "新增", "text": "积分兑换商品" }] }
→ 201 { version, targetRef, lastAttempt, indexReport }
```

- 主版本从当前正式内容（`main`）起步；还没有定稿时是一个空的初始提交。
- 编号必填，项目内唯一（大小写不敏感，已放弃的也算），不能含 `/`；重复返回 409 `number_conflict`。长度上限见能力探测的 `limits`。

然后 clone、切到版本分支、写文件（含 `AGENTS.md`）、提交、推送到 `version.branch`（第 4 节）。推送后 `GET /versions/:vid` 里 `hasContent` 变为 `true`，`headOid` 等于你推上去的提交。

### 6.2 继续修改草稿

- 内容：在版本分支上继续提交、推送即可，次数不限，可以强推。
- 名称、目标、描述：`PATCH /versions/:vid { name?, goal?, description?, expectedRev }`。只有草稿能改；作者改自己的版本，项目创建者和管理员能改所有人的版本；编号不能改。

### 6.3 申请定稿与审核

```http
GET  /api/collab/v1/versions/:vid/index-check          ← 先预检项目索引（第 5 节）
POST /api/collab/v1/versions/:vid/submit
{ "expectedRev": 3, "opId": "<UUID>", "description": [ …可选，最终描述… ] }
```

- `description` 可选：**不传则沿用当前描述**；传了就整体替换（传 `[]` 会清空）。
- 只有版本作者能申请，版本必须是草稿。
- 版本还没推过内容（`hasContent: false`）也能申请，工具最好在申请前检查并提醒用户。
- 返回的 `result`：

| result | HTTP | 含义 | 工具接下来 |
|---|---|---|---|
| `pending` | 200 | 已进入待审核，等创建者审核。附 `indexReport`，有问题建议先补 | 把 `indexReport.problems` 给用户看；之后轮询版本状态 |
| `final` | 200 | 已定稿（创建者自己的版本申请即定稿） | 拉回正式内容（6.5） |
| `executing` | 202 | 定稿还在处理中 | 隔 1–2 秒 `GET /versions/:vid`，直到 `state` 变成 `final` 或 `draft` |

- 定稿失败（如 `behind_target`、`index_invalid`、`maint_contaminated`）返回错误，版本已回到草稿，`details.attemptId` 是这次尝试的编号，原因同时写进版本的 `lastReason`。

待审核阶段：

| 动作 | 接口 | 谁能做 |
|---|---|---|
| 撤回（回到草稿，可继续推送） | `POST /versions/:vid/withdraw { expectedRev? }` | 作者 |
| 通过（定稿） | `POST /versions/:vid/approve { expectedRev, opId }` | 仅项目创建者 |
| 退回（附原因，回到草稿） | `POST /versions/:vid/return { reason, expectedRev }` | 仅项目创建者 |

待审核时内容已冻结：作者不能推送，任何人都不能改版本信息。审核人看到的就是申请时那一刻的内容（`headOid`）。

### 6.4 查看版本内容

| 接口 | 返回 |
|---|---|
| `GET /versions/:vid/commits` | 本版本的提交记录（新到旧） |
| `GET /versions/:vid/diff[?against=base]` | 相对目标线（默认）或起点的文件级差异 |
| `GET /versions/:vid/tree?path=<目录>` | 目录列表，`path` 为空表示根目录 |
| `GET /versions/:vid/raw?path=<文件>` | 文件原文（HTML、SVG 按纯文本返回，不在主站执行） |
| `POST /versions/:vid/preview-link { path? }` | 预览地址 `{ url, expiresAt }`，有效 1 小时，可在浏览器打开 Demo |
| `GET /versions/:vid/agent-prompt` | 一段给 Agent 的说明（版本信息、读取方式、Git 命令），可直接粘贴给 Claude Code 等 |
| `GET /versions/:vid/index-check` | 项目索引预检（第 5 节） |

这些接口读的都是该版本「当前可见」的提交：草稿读分支最新，待审核读冻结提交，定稿读定稿提交。

### 6.5 拉回正式内容

定稿后：`main`（或修订的维护线）指向定稿提交，标签 `release/<编号>` 指向同一提交，标签说明里有版本名称、目标、描述、作者和审核人。

```bash
git fetch origin main --tags
git rev-parse 'release/V1.0^{commit}'   # 等于定稿版本的 headOid
```

项目的 `official` 字段给出最近一次定稿的版本与提交。

### 6.6 基于定稿开修订

已定稿的版本发现问题，开一个修订：

```http
POST /api/collab/v1/projects/:pid/versions
{ "name": "修正兑换按钮文案", "sourceFinalId": "<该系列当前定稿的版本ID>" }
```

- 修订从该系列当前定稿起步；`number` 不传时平台给默认编号（`V1.0` 的修订依次为 `V1.0.1`、`V1.0.2`…）。
- `sourceFinalId` 必须是这个系列**当前**的定稿（系列里已有更新的修订定稿时，要基于那个），否则 400，`details.currentFinalId` 告诉你应该用哪个。
- 修订的目标线：正式线还停在该系列定稿上时是 `main`；正式线已经往前走了（有更新的主版本定稿）时是维护线 `maint/<系列ID>`，修订不会影响新版本。目标线见版本详情的 `targetRef`。

### 6.7 被别人先定稿了：同步后再申请

版本起步后，目标线上又有别的版本定稿，你的版本就「落后」了（`behindTarget: true`）。这时申请会返回 409 `behind_target`。平台不替你合并，工具在本机合并：

```bash
# targetRef 来自 GET /versions/:vid，例如 refs/heads/main
git fetch origin <targetRef>
git merge FETCH_HEAD            # 有冲突时交给用户解决
git push origin HEAD:<branch>
```

推送后再申请（重新读一次版本拿新的 `rev`）。

修订走维护线时还有一条检查：维护线上的修订不能混入别的系列的新定稿，否则返回 409 `maint_contaminated`。修订只同步自己的目标线，不要合并 `main`。

### 6.8 放弃与恢复

- `POST /versions/:vid/abandon { expectedRev? }`：草稿或待审核可以放弃，作者或项目创建者操作。编号不能再用。
- `POST /versions/:vid/resume { expectedRev? }`：恢复为草稿。
- 列表默认不含已放弃的版本，要看加 `?includeAbandoned=1`。

### 6.9 成员管理

| 动作 | 接口 | 谁能做 |
|---|---|---|
| 看成员 | `GET /projects/:pid/members` → `{ members: [{ userId, name, role, addedAt }] }` | 成员 |
| 选人 | `GET /projects/:pid/member-candidates` → `{ users: [{ id, name, isMember }] }`：站内全部有效账号，`isMember` 标出已在项目里的 | 仅创建者 |
| 加人 | `POST /projects/:pid/members { userId 或 name, role? }` → 201 `{ member }`；`role` 为 `admin` 或 `member`（默认） | 仅创建者 |
| 改角色 | `PATCH /projects/:pid/members/:uid { role }` → `{ member }` | 仅创建者 |
| 移除 | `DELETE /projects/:pid/members/:uid` → `{ removed }` | 仅创建者 |

- 创建者（`lead`）的角色不能改、不能被移除。
- 已是成员再加返回 409 `name_conflict`；账号不存在 404。
- 移除立即生效：被移除的人马上拉不了、推不了 Git；私有项目或不在其部门/团队可见范围内的 `team` 项目，HTTP 接口对他按不存在处理（404）；仍具备该项目部门团队查看权限（同部门 / 授权部门 / 全部部门 / 站点管理员）时仍能只读，写操作返回 403 `not_member`。

### 6.10 分享链接

一个项目最多一条有效的访客链接。访客打开后能看版本列表和每个版本的文件、文档与 Demo（不显示作者、退回原因、提交记录，也不能拉 Git）。外部访客分享链接（`/share/:shareId`）独立授权，不受项目 `private`/`team` 与部门归属影响。

| 动作 | 接口 | 返回 |
|---|---|---|
| 查看 | `GET /projects/:pid/share` | `{ share }`，没有有效链接时 `share` 为 `null` |
| 新建 | `POST /projects/:pid/share { password? }`（密码 6–200 字，可不设） | 201 `{ share }`；已有有效链接时 409 `share_already_exists` |
| 设置或修改密码 | `PATCH /projects/:pid/share { "action": "set", "password": "…" }` | `{ share }`，`passwordVersion` +1，已输过旧密码的访客要重新输入 |
| 去掉密码 | `PATCH /projects/:pid/share { "action": "remove" }` | `{ share }` |
| 撤销 | `DELETE /projects/:pid/share` | 204；之后可以再新建一条（链接号不同） |

`share` 为 `{ shareId, url, createdAt, passwordVersion, hasPassword }`，`url` 就是发给访客的地址。创建者和管理员可以管理分享；没有有效链接时 `PATCH`、`DELETE` 返回 404 `share_not_found`。

## 7. 接口清单

前缀 `<主站>/api/collab/v1`。除能力探测外，全部需要 `Authorization: Bearer prd_…`。

| 方法与路径 | 请求 | 成功响应 | 谁能调 |
|---|---|---|---|
| `GET /`（即 `/api/collab/v1`） | — | 能力探测（第 1 节） | 任何人，不需登录 |
| `GET /projects` | — | `{ projects }`：我能读的协同项目，新的在前 | 任何登录用户 |
| `POST /projects` | `{ name, visibility, requestId }` | 201 `{ project }`（重放 200） | 设置过个人密码的用户 |
| `GET /projects/:pid` | — | `{ project }` | 可读者 |
| `POST /projects/:pid/init` | — | `{ project }` | 创建者，且仓库初始化失败、没有任何版本 |
| `GET /projects/:pid/versions[?includeAbandoned=1]` | — | `{ versions }`：主版本倒序，每个带 `revisions`（修订，倒序） | 可读者 |
| `POST /projects/:pid/versions` | `{ name, number?, goal?, description?, sourceFinalId? }` | 201 版本详情 | 成员 |
| `GET /versions/:vid` | — | `{ version, targetRef, lastAttempt, indexReport }`（`indexReport` 仅待审核时有） | 可读者 |
| `PATCH /versions/:vid` | `{ name?, goal?, description?, expectedRev }` | 动作结果 | 作者；创建者与管理员可改所有人的 |
| `GET /versions/:vid/index-check` | — | `{ commitOid, indexReport }` | 可读者 |
| `POST /versions/:vid/submit` | `{ expectedRev, opId, description? }` | 动作结果（见 6.3） | 作者 |
| `POST /versions/:vid/withdraw` | `{ expectedRev? }` | 动作结果 | 作者 |
| `POST /versions/:vid/approve` | `{ expectedRev, opId }` | 动作结果 | 仅创建者 |
| `POST /versions/:vid/return` | `{ reason, expectedRev }` | 动作结果 | 仅创建者 |
| `POST /versions/:vid/abandon` | `{ expectedRev? }` | 动作结果 | 作者或创建者 |
| `POST /versions/:vid/resume` | `{ expectedRev? }` | 动作结果 | 作者或创建者 |
| `GET /versions/:vid/commits` | — | `{ commits, truncated }` | 可读者 |
| `GET /versions/:vid/diff[?against=base]` | — | `{ base, head, files }` | 可读者 |
| `GET /versions/:vid/tree?path=` | — | `{ commitOid, path, entries }` | 可读者 |
| `GET /versions/:vid/raw?path=` | — | 文件原文 | 可读者 |
| `POST /versions/:vid/preview-link` | `{ path? }` | `{ url, expiresAt }` | 可读者 |
| `GET /versions/:vid/agent-prompt` | — | `{ prompt, gitUrl }`（非成员 `gitUrl` 为 `null`） | 可读者 |
| `GET /projects/:pid/members` | — | `{ members }` | 成员 |
| `GET /projects/:pid/member-candidates` | — | `{ users }` | 仅创建者 |
| `POST /projects/:pid/members` | `{ userId 或 name, role? }` | 201 `{ member }` | 仅创建者 |
| `PATCH /projects/:pid/members/:uid` | `{ role }` | `{ member }` | 仅创建者 |
| `DELETE /projects/:pid/members/:uid` | — | `{ removed }` | 仅创建者 |
| `GET /projects/:pid/share` | — | `{ share }` | 创建者、管理员 |
| `POST /projects/:pid/share` | `{ password? }` | 201 `{ share }` | 创建者、管理员 |
| `PATCH /projects/:pid/share` | `{ action: "set", password }` 或 `{ action: "remove" }` | `{ share }` | 创建者、管理员 |
| `DELETE /projects/:pid/share` | — | 204 | 创建者、管理员 |

「动作结果」为 `{ result, version, indexReport?, attemptId? }`，`version` 是动作之后的最新版本卡片，`result` 取 `pending` / `final` / `executing` / `draft` / `abandoned`。

「可读者」= 项目成员（跨部门协作成员天然可读）；`team` 可见的项目另含具备该项目所属部门查看权限的站内登录用户（同部门成员、授权可见部门负责人、全部部门可见用户及站点管理员；非成员只读，拿不到 Git 地址）。跨部门无权查看的站内请求一律返回 404；外部访客分享链接不受部门影响。`contractVersion = 1` 与所有请求参数 100% 向后兼容，零改动。

账号信息：`GET <主站>/api/v1/me` → 当前用户 `{ id, name, … }`。

## 8. 错误码与处理

| error_code | HTTP | 含义 | 工具该怎么做 |
|---|---|---|---|
| `unauthorized` | 401 | 令牌无效、被撤销或账号停用 | 删本地令牌，重新授权 |
| `not_found` | 404 | 项目或版本不存在、私有项目非成员、跨部门无权查看该 `team` 项目，或服务端没开协同功能 | 提示「找不到或没有权限」；能力探测也 404 时提示服务端未开启 |
| `forbidden_role` | 403 | 是成员但角色不够，如非作者申请、非创建者审核、非创建者管理成员 | 提示需要谁来操作 |
| `not_member` | 403 | 你已被移出项目 | 提示已被移出 |
| `personal_password_required` | 403 | 账号还没设置个人密码 | 引导用户去网页设置 |
| `validation_error` | 400 | 参数不合法，`message` 说明原因，`details.field` 指出字段 | 修正参数 |
| `name_conflict` | 409 | 项目重名，或该账号已是成员 | 换名或忽略 |
| `number_conflict` | 409 | 版本编号已被占用 | 换编号 |
| `state_changed` | 409 | 版本在你读取之后被改过，或当前状态不允许该动作；`details` 带最新 `rev` 与 `state` | 重新读取版本，按最新状态再决定 |
| `version_not_draft` | 409 | 只有草稿能执行该操作 | 刷新状态 |
| `version_pending` | 409 | 版本待审核，不能改也不能推 | 先撤回 |
| `version_finalizing` | 409 | 版本正在定稿 | 稍后再看 |
| `behind_target` | 409 | 版本落后于目标线 | 同步后再申请（6.7） |
| `maint_contaminated` | 409 | 维护线修订混入了别的系列的定稿 | 回退到只含本系列内容后再申请 |
| `index_invalid` | 422 | `AGENTS.md` 项目索引不合格，版本已退回草稿 | 按 `lastReason` 补好索引，推送后重新申请 |
| `share_already_exists` | 409 | 项目已有有效的分享链接 | 用现有链接，或先撤销再新建 |
| `share_not_found` | 404 | 项目没有有效的分享链接 | 先新建 |
| `repo_busy` | 409 | 项目正在处理其他 Git 操作 | 稍后用同一请求重试 |
| `repo_not_ready` | 409 | 仓库还在初始化或初始化失败 | 稍后再试；失败时创建者重试初始化 |
| `idempotency_conflict` | 409 | `requestId` / `opId` 已被别的操作用过 | 换一个新值 |
| `gateway_unavailable` / `authentication_unavailable` | 503 | 服务暂时不可用 | 稍后重试；申请与通过用同一个 `opId` 重试 |

Git 推送被拒时，git 会打印服务端给出的中文原因（以 `remote:` 开头），直接展示给用户即可。

## 9. 角色与权限

| 能力 | 创建者（lead） | 管理员（admin） | 成员（member） |
|---|---|---|---|
| 读项目、版本、内容；拉取 Git | ✓ | ✓ | ✓ |
| 新建版本与修订；向自己的草稿推送 | ✓ | ✓ | ✓ |
| 改版本名称、目标、描述 | 所有人的 | 所有人的 | 自己的 |
| 申请定稿、撤回 | 自己的 | 自己的 | 自己的 |
| 通过、退回 | ✓ | — | — |
| 放弃、恢复 | 所有人的 | 自己的 | 自己的 |
| 看成员 | ✓ | ✓ | ✓ |
| 选人、加人、改角色、移除 | ✓ | — | — |
| 管理分享链接 | ✓ | ✓ | — |

创建者自己的版本申请即定稿，不需要再审核。

## 10. 兼容承诺与已知限制

**兼容承诺（契约版本 1 之内）**

- 只增字段、接口和错误码，不删除、不改名、不改语义。工具请忽略不认识的字段，遇到不认识的 `error_code` 按 HTTP 状态码兜底处理。
- 有不兼容变化时，接口前缀和 `contractVersion` 一起升级，旧版本保留一段过渡期。

**已知限制**

- 令牌没有权限范围：一枚令牌可以做该账号能做的所有事。
- 没有状态变化通知，工具需要轮询（建议只轮询自己关心的版本，间隔不小于 5 秒）。
- 只支持桌面、命令行和服务端工具；主站不允许浏览器网页跨站调用。
- 生产环境暂为 http，令牌在网络上明文传输。
- 只有项目创建者能审核，创建者长期不在时待审核版本无法定稿。

## 11. 示例脚本

[`quickstart.mjs`](quickstart.mjs) 从零走完：能力探测 → 授权 → 建项目 → 建版本 → 推送 → 预检索引 → 申请即定稿 → 拉回正式内容 → 建分享链接 → 开修订并定稿 → 新版本被抢先定稿后同步再定稿；提供第二个账号的令牌时，再演示「选人加成员 → 成员申请 → 创建者审核通过」。

```bash
# 需要 Node 18+、git 2.31+
node quickstart.mjs --server <主站> --app <工具名>                       # 打开浏览器授权后执行
PRDLAB_TOKEN=prd_… node quickstart.mjs --server <主站>                    # 已有令牌
PRDLAB_TOKEN=prd_… PRDLAB_MEMBER_TOKEN=prd_… node quickstart.mjs --server <主站>   # 加演示审核流程
```

脚本会在 PRD-Lab 上新建一个名为「接入示例 <时间>」的私有项目，本地工作目录在系统临时目录下，结束后删除（加 `--keep` 保留）。每一步都会核对结果，任何一步与预期不符就停下并打印原因。

## 附：版本模型对应建议

各工具自己的版本概念不同，建议按下面对应，不要求工具改变本地习惯：

| 工具里 | PRD-Lab 协同项目里 |
|---|---|
| 一次要交付的版本（如「V1.3」） | 一个主版本，编号由用户填 |
| 对已交付版本的修补 | 修订（`sourceFinalId` 指向该系列当前定稿） |
| 本地自动存档、过程提交 | 版本分支上的普通提交，推不推、推几次由工具定 |
| 本地「封版」「定稿」 | 推送 + 申请定稿；是否成为正式内容以 PRD-Lab 定稿为准，定稿后拉回 `release/<编号>` |
| 本地自己的标签 | 不推送；正式标签只看 `release/<编号>` |
| 本地私有资料 | 推送前排除 |
| 同一版本的多套方案 | 方案在工具本地；选定后推到该版本分支（或各开一个版本，用不上的放弃） |

---

本文是接入说明的唯一原稿。改完运行 `node integrations/collab/build-html.mjs`，重新生成同目录的 `接入说明.html`（发给接入方查看用）。
