# 旧普通上传项目兼容流程（`kind: upload` / 画板发版）

仅在以下情况使用本流程：
- 当前目录 `.prdrc.json` 是普通项目（含 `projectName` / `versionName`），或用户指定了已有 `kind: "upload"` 项目；
- 用户明确要求建普通静态上传项目、上传 `html-canvas` / `pm-canvas` 画板；
- 或 `doctor --json` 显示服务端 `collabEnabled === false`。

> 协同项目（`kind: "collab"`）请走 [collaboration.md](collaboration.md)，不要对协同项目套用 `--renderer` 或快照逻辑。
> 下文 `PRD` 代表 `node "<SKILL_DIR>/scripts/prd.cjs"`（或新版全局 `prd`）；已挂载 MCP 时调用括号内对应工具。

---

## 一、普通项目发版（打包上传 + 默认分享链接）

### 步骤 1 · 确定目标项目和方案
- `doctor --json` 显示 `directory.kind === "upload"` → 直接复用其中的 `projectName` 和 `versionName`。
- 否则调 `PRD list projects --json`（MCP：`list_projects`）列出已有普通项目与方案供用户选择（或按用户指定的名称新建）；选完后记下 `projectName` 与 `versionName`。
- ⚠️ 目录无 `.prdrc.json` 时，**必须显式传 `--project "<项目名>" --version "<方案名>"` 与 `--no-interactive`**，避免 CLI 进入交互式提问卡死。

### 步骤 2 · 确定改动说明（`change_note`）
用户原话已有说明则直接用，否则问一句：「这次有哪些改动？一句话总结即可。」

### 步骤 3 · 判别预览方式（`--renderer`）并上传
CLI 不会把 `renderer` 写进 `.prdrc.json`，**每次 push 都必须先看目录结构并显式传 `--renderer`**：

| 目录特征 | 传参 `--renderer` | 说明 |
|---|---|---|
| 根目录有 `canvas.json` 且含 `"format": "board/v1"`（常配 `blocks/`、`assets/`、`docs/`） | `html-canvas` | 无限画布布局 + `docs/` 文档面板 |
| 根目录有 `index.html` + `canvas.json`，且 `canvas.json` **没有** `format` 字段（常配 `rows/`、`docs/anchors.json`） | `pm-canvas` | 平铺画板 + 锚点 + `docs/` 备注 |
| 普通单页 / 多页 HTML demo，根目录有入口 HTML，无 `canvas.json` | `default` | 直接打开入口 HTML |

执行上传：
```bash
# 有 .prdrc.json 时
PRD push "<目录>" --json --no-interactive --change-note "<改动说明>" --renderer <html-canvas|pm-canvas|default> [--force-new]

# 无 .prdrc.json 时
PRD push "<目录>" --json --no-interactive --change-note "<改动说明>" --renderer <html-canvas|pm-canvas|default> --project "<项目名>" --version "<方案名>" [--force-new]
# MCP: push { dir, changeNote, renderer, project, version, forceNew }
```

核对返回 JSON：
- **校验 `snapshot.rendererName`**：传 `html-canvas` / `pm-canvas` 时应为同名字符串，传 `default` 时为 `null`；画板顺带核对 `__computed.docs` / `__computed.hasAnchors` 与本地一致。
- 记下顶层 `versionId`（方案 ID，**分享链接挂在 `versionId` 上，不是 `snapshot.id`**）。
- 若 `duplicateOfActive: true` → 告诉用户「内容与上次完全相同，命中现有快照 v{seqNo}」，照常返回分享链接；如用户明确要求另建新版本，可加 `--force-new`（MCP：`forceNew: true`）重发。

### 步骤 4 · 默认查/建方案级分享链接
详见 [errors-and-sharing.md](errors-and-sharing.md)：
1. 先跑 `PRD share list <versionId> --json`（MCP：`share_list`）。
2. 已有链接直接复用；没有链接（`{"share":null}`）则创建默认无密码链接 `PRD share create <versionId> --json`（MCP：`share_create`）。
3. 提醒用户：链接对应整个方案（之后再推新版本刷新同一链接即可看到），默认无密码；如需加/改/去密码直接说一声（用 `share password` 原地生效不换链接）。

---

## 二、查询普通项目历史时间轴

1. `PRD list projects --json`（MCP：`list_projects`）定位项目与目标方案 `versionId`。
2. `PRD list snapshots <versionId> --json`（MCP：`list_snapshots`）按 `seqNo` 倒序展示版本号、标签、上传者、时间与改动说明。

---

## 三、普通项目管理（新建 / 重命名 / 归档）

- **新建普通项目**（仅用户明确要普通上传项目或服务端未开协同）：
  ```bash
  PRD project create "<项目名>" [--visibility team] --json
  # MCP: create_project { name, type: "upload", visibility }
  ```
- **在已有普通项目下新建方案**：
  ```bash
  PRD version create <pid> "<方案名>" --json
  # MCP: create_version { projectId, name }
  ```
- **重命名**（先 `list` 拿真实 ID；普通项目方案不可套用到协同版本）：
  - 项目：`PRD project rename <pid> "<新名>" --json`
  - 方案：`PRD version rename <vid> "<新名>" --json`
  - 快照：`PRD snapshot rename <sid> --change-note "<说明>" [--version-label "4.0.4"] --json`
- **归档（软删）**：⚠️ **必须先向用户复述影响范围并获得确认**，确认后带 `--yes` 执行：
  - `PRD project archive <pid> --yes --json`
  - `PRD version archive <vid> --yes --json`
  - `PRD snapshot archive <sid> --yes --json`
