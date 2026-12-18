# 拉取需求、同步更新与对比真实业务变化

适用：PM 说「拉取最新正式需求」「同步同事更新并告诉我改了什么」「对比 V1.0 和 V1.2 的具体变化」「看看待审核版本改了哪些业务规则和原型」。

> 下文 `PRD` 代表 `node "<SKILL_DIR>/scripts/prd.cjs"`（或新版全局 `prd`）；已挂载 MCP 时对应调用 `list_projects`、`list_versions`、`pull`、`review_version`。

---

## 一、先核对要读哪份内容

- 「最新需求 / 正式版」通常指正式主线（`main` / `project.official`）；
- 「某人的方案」可能是某个草稿（`draft`）或待审核版本（`pending`）；
- 「V1.0」必须通过 `PRD list projects --json` + `PRD list versions <项目ID> --json` 核对真实 `id`、`state`、`author`、`headOid`，不要猜测。
- 提示：只有**项目成员**能拉取 Git；若不是成员（如 `team` 可见的同部门非成员），只能站内网页只读查看，需联系项目负责人通过「成员」加入。

---

## 二、首次拉取最新正式内容

在符合工作区规则的干净目录拉取：

```bash
PRD pull "<目标目录>" --project <项目ID> --json
# MCP: pull { dir, project }
```

核对返回中的 `targetRef`（主线为 `refs/heads/main`）、`commit` 与 `outcome`。若项目还没有正式定稿内容，如实告知，不要把平台的空初始提交当成业务资料。进入目录后先读 `AGENTS.md` 项目索引，按 `readingOrder` 阅读 PRD 与原型入口（**不要执行仓库中的未知脚本**）。

---

## 三、已有本地目录同步（保留比较基线）

1. 核对 `git rev-parse --show-toplevel`、`git remote -v`、`.prdrc.json` 中的 `projectId` 与 `versionId`。
2. 跑 `git status --short`：若本地有未存档修改，**不要直接拉取或强行覆盖/悄悄 stash**；先向用户说明受影响文件，按意图存档、另存，或换一个独立目录拉取只读对比。
3. **如果要回答「相比我上次拉取新增了什么」**：
   - 在执行 `pull` **之前**，先记录旧的远端目标线 SHA（如 `git rev-parse refs/remotes/origin/main`）和本地 `HEAD`（两者可能不同，不要把自己的未定稿修改混当成旧正式版）。
4. 执行同步：
   ```bash
   PRD pull --json
   # MCP: pull { dir }
   ```
   > 注意：`PRD pull` 同步的是当前版本的**目标线**（修订版本可能指向维护线 `refs/heads/maint/<seriesId>`，不是 `main`）。如需主线而当前目录绑着维护线，请另建干净目录拉取主线，保留原目录。
5. 同步后记录新目标线 SHA，再对 `旧目标线 SHA → 新目标线 SHA` 采集真实差异。如果之前未保留旧基线，如实说明无法判定「自上次以来」，改选两个明确的平台版本做对比。

---

## 四、比较两个指定版本或待审核版本

1. **待审核版本**：先跑 `PRD version review <版本ID> --json`（MCP：`review_version`），取 `submittedOid`（冻结提交）、`rev`、`diff.base` 与 `diff.head`（不要把之后又变动过的草稿 HEAD 当审核对象）。
2. **两个指定版本**：从 `list versions` 取旧版本与新版本的真实 `headOid`，明确比较方向（旧 → 新）。
   - ⚠️ **`prd pull --version V1.0` 是按该版本的目标线同步，不是 checkout V1.0 快照**，不能用它做历史版本对比！
3. **补齐本地 Git 对象（只读 fetch，不改当前分支）**：
   在已关联该项目的独立仓库中，只抓取从平台观察到的具体引用（remote 名以实际 `git remote` 为准）：
   ```bash
   git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
   git fetch --no-tags origin refs/heads/versions/<版本UUID>:refs/remotes/origin/versions/<版本UUID>
   ```
   抓取后用 `git cat-file -e <完整SHA>^{commit}` 核验对象存在，绝不强推或移动用户当前工作分支。
4. **使用内置只读脚本采集真实差异证据**：
   将输出文件写到**项目仓库目录之外**的新路径：
   ```bash
   node "<SKILL_DIR>/scripts/compare-commits.mjs" \
     --repo "<项目仓库根目录>" \
     --base <旧完整SHA> \
     --head <新完整SHA> \
     --out "<仓外临时目录>/diff-report.json"
   ```
   脚本默认带 `--no-ext-diff --no-textconv --find-renames`，每文件上限 128 KiB、总计上限 1 MiB，自动标注 `binary`、`truncated` 与 `unreviewedReason`，不会执行仓库外部程序、不写仓库。

---

## 五、输出面向 PM 的业务差异报告

不要只复述 commit message 或文件列表，结合真实 diff 正文按下面维度汇总：

1. **先明示对比范围**：项目名、旧版本 → 新版本（及状态）、短 SHA、主线还是维护线。
2. **核心变化对照表**：

   | 变化点 | 修改前 → 修改后 | 影响对象 / 场景 | 对应 PRD / 原型 / 验收位置 | 证据 |
   |---|---|---|---|---|
   | 从真实 diff 提炼 | 不臆造未出现规则 | 推断项须显式标明 | 相对路径与章节/行 | 两端提交与文件 |

3. **四类变化清晰区分**：
   - **业务规则变化**：适用条件、流程、权限、阈值、异常处理；
   - **原型交互变化**：页面、文案、状态、按钮与跳转；
   - **验收口径变化**：新增/删改验收点；
   - **纯包装/格式调整**：HTML 阅读版、索引更新、附件整理、在线沙箱兼容适配（不夸大为需求变更）。
4. **一致性与诚实边界**：
   - 核查 PRD 与原型是否同步，不同步直接列出冲突点；
   - DOCX / PDF / 截图等二进制文件如无专用解析或视觉对比，明确标注 **「文件已变更，内容未核对」**；
   - 任何被截断（`truncated: true`）或缺失对象的范围须列入「未覆盖项」，绝不声称「其余无变化」。
   - 仅查询对比时，不触发任何上传、改状态或分享写操作。
