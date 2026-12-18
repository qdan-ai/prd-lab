# 资料整理、`AGENTS.md` 项目索引规范与在线预览验收

---

## 一、资料整理与业务原件保护

1. **独立接入目录，不动已有项目结构**：已有协同仓库增量更新时保持原目录布局，不要为套模板随意移动资产。新项目可参考以下结构（非强制）：
   ```text
   项目根/
     AGENTS.md            # 根目录项目索引（定稿必检）
     README.md            # 可选说明
     index.html           # 可选项目导览首页
     docs/PRD.md          # Markdown 需求正文（便于 diff 与 Agent 阅读）
     docs/...             # 补充规格、接口说明、阅读版 HTML 等
     prototypes/          # 静态可预览的原型产物
     attachments/         # Word / PDF / 图片等附件原件
   ```
2. **正式需求源优先**：
   - 上传保留用户确认的业务原文；原型只表达可观察交互，**不可**依据原型页面反推臆造已批准业务规则，也不要把原稿里的「待确认项」擅自改成「已确认」。
   - Markdown 优先作为可对比的需求文本；Word / PDF 保留原件，如需在线阅读版或语义对比须借助相应文档工具并如实说明有损范围。
   - React / Vue 等源代码型原型需先构建出静态产物（相对路径资源），不要把无法直接运行的源码当作可预览 Demo。
   - 根 `index.html` 与文档链接一律使用包内相对路径，禁止写本机绝对路径（如 `C:\...`、`/Users/...`）或临时预览 token URL。

---

## 二、`AGENTS.md` 项目索引规范（`prdlab-index/1`）

协同项目**正式定稿时**服务端会强制校验根目录 `AGENTS.md` 里的项目索引专节（普通推送不拦，成员申请时预警，创建者直接定稿或审核通过时不合格直接 422 `index_invalid` 退回）。它也是下游开发 AI / 评审 AI 按顺序阅读项目资料的标准入口地图。

### 标准格式模板

````markdown
<!-- prdlab:project-index:v1:begin -->
## 项目索引

```json prdlab-index
{
  "format": "prdlab-index/1",
  "projectId": "<从平台读取的真实项目UUID>",
  "introduction": "项目背景与核心范围（一句话说明）",
  "workGoal": "本版本要解决的核心问题",
  "documents": [
    { "path": "docs/PRD.md", "title": "产品需求文档（PRD）" }
  ],
  "demos": [
    { "path": "prototypes/index.html", "title": "交互原型 Demo" }
  ],
  "readingOrder": ["docs/PRD.md", "prototypes/index.html"],
  "constraints": ["业务规则以正式需求文档为准，改动需同步更新原型与索引。"]
}
```
<!-- prdlab:project-index:v1:end -->
````

### 严格校验规则（与服务端 `checkProjectIndex` 一致）

| 项 | 规则 |
|---|---|
| 起止标记 | `<!-- prdlab:project-index:v1:begin -->` 与 `<!-- prdlab:project-index:v1:end -->` 必须各出现**恰好 1 次**且 begin 在前；重复或顺序错乱时**停止自动修改**，交给用户手工整理 |
| 专节内容 | 专节内须包含 `## 项目索引` 标题行，以及**恰好 1 个** ```` ```json prdlab-index ```` 代码块；专节外的其他 Markdown 内容必须原样保留 |
| 必填非空 | `format`（固定 `"prdlab-index/1"`）、`projectId`、`introduction`、`workGoal`、`documents`（至少 1 项）、`readingOrder`（至少 1 项） |
| 允许空数组 | `demos`（`[{ path, title }]`）、`constraints`（必须是字符串数组） |
| `versionId` | **强烈建议省略**（若多个并行版本都写该字段，同步合并时必然冲突）；若填写则必须为字符串 |
| 路径规范 | 相对仓库根目录、使用 `/`、**大小写精确匹配**（含 macOS/Windows）、文件真实存在、非符号链接、禁止 `/` 开头、`..`、`\` |
| 阅读顺序 | `readingOrder` 的每一项都必须是已在 `documents` 或 `demos` 中登记过的路径 |

### 使用内置脚本安全校验与写入

将准备好的 JSON 保存到**项目仓库目录之外**的临时文件（例如系统临时目录），再运行本 Skill 附带的脚本：

```bash
# 校验并安全写入 AGENTS.md 专节（保留专节外用户全部内容）
node "<SKILL_DIR>/scripts/project-index.mjs" --root "<项目根目录>" --config "<仓外临时index.json>" --project <项目ID> --write

# 只读校验现有 AGENTS.md
node "<SKILL_DIR>/scripts/project-index.mjs" --root "<项目根目录>" --project <项目ID>
```

写入并 `push` 后，申请定稿前再跑一次服务端预检 `node "<SKILL_DIR>/scripts/prd.cjs" version index-check <版本ID> --json`（MCP：`index_check`），以服务端 Git 树核验为准。

---

## 三、上传前防泄漏范围检查

因为 `prd push` 会对未存档文件执行 `git add -A`，推送前必须检查：
1. `git rev-parse --show-toplevel` 确认是当前独立项目目录，不是外层工作区。
2. `git status --short` 与 `git ls-files --others --exclude-standard` 核对将纳入提交的文件，剔除：
   - `.env*`、密钥/证书、`.prdrc`、数据库导出、真实客户敏感数据；
   - `node_modules/`、构建缓存、日志、系统垃圾文件（`.DS_Store`）；
   - 本 Skill 目录或 CLI 脚本本身。
3. 已被 Git 跟踪的误加文件不能仅靠 `.gitignore` 忽略，需先 `git rm --cached <文件>`（保留本地文件）。

---

## 四、在线预览验收与沙箱限制

1. **协同在线预览沙箱限制（重要）**：
   - 协同项目在线预览运行在严格浏览器沙箱中：**`localStorage`、`sessionStorage`、`IndexedDB`、`Cookie` 均不可用（访问会抛异常）**，**`Web Worker` 也不可用**。
   - 若原型 Demo 依赖上述存储（如记住登录态、缓存草稿），应在发布副本中加 `try/catch` 降级到内存状态（保留原件、不削弱平台隔离）。
   - 若离线单文件 HTML 内嵌 frame 在沙箱预览中出现空白，可考虑保留离线原件的同时提供相对路径的多文件入口 HTML（先复现再做最小适配）。
2. **验收方式**：
   - 调用 `PRD version preview-link <版本ID> --json`（MCP：`preview_link`）或在项目页点对应版本「查看」获取最新提交的预览链接（注意：旧预览链接绑定旧提交，重推后需重新获取）。
   - 若当前环境无法使用浏览器打开预览，回复中必须明确写出 **「上传已完成，网页未验证」**，不可把 CLI 成功当成网页预览通过。
