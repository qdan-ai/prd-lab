# 产品经理实战对话样例

以下 8 个高频场景演示了 PM 装完一站式 `prd-publish` Skill（v2.0）后，在不同 Agent 工具中用自然语言指挥操作的完整闭环。

> 说明：示例中的 UUID 与链接均为占位，实际运行时 Agent 会按 `config.json`（默认 `{{ENDPOINT}}`）与真实接口返回填入；如已挂载 PRD-Lab MCP 会自动优先调 MCP 工具，否则直接调用包内 `scripts/prd.cjs`。

---

## 样例 1：新 PM 首次使用（零源码门槛 + 浏览器一键授权）

**PM**：帮我把这个目录里的需求方案上传到 PRD-Lab

**Agent**：
1. 跑内置 `scripts/prd.cjs doctor --json`，发现 `loggedIn: false`。
2. 直接启动授权命令（或若在沙箱内则把这一行发给 PM 在终端跑）：
   `node "<SKILL_DIR>/scripts/prd.cjs" login --endpoint {{ENDPOINT}} --app "<工具名>"`
3. 回复 PM：
   > 我已启动 PRD-Lab 授权并打印了授权链接，请在弹出的浏览器页面确认是你的账号后点「授权」即可（如果还没设置过个人密码，请先去 `{{ENDPOINT}}/settings/password` 设一个个人密码）。点完告诉我一声，我马上帮你继续上传！

---

## 样例 2：首次建项目并上传方案（默认建协同项目 + 自动生成 `AGENTS.md` 索引 + 自动给分享链接）

**PM**：建个新项目叫「积分商城一期」，团队可见，把当前目录的 PRD 和原型都传上去

**Agent 内部闭环**：
1. `doctor --json` 确认 `collabEnabled: true`、`git` 就绪。
2. 确认当前目录不在无关外层仓库内；默认建协同项目：
   `project create "积分商城一期" --type collab --visibility team --json`
3. 准备独立目录并建首个草稿版本 `V1.0`（带名称、目标、初始描述）。
4. 扫描 `docs/PRD.md` 和 `prototypes/index.html`，调用 `scripts/project-index.mjs --write` 自动生成合法的 `AGENTS.md` 项目索引（省略 `versionId`、大小写精确校验通过）。
5. `git status --short` 核对无敏感文件 → 执行 `push`。
6. 调用 `version index-check` 服务端复检通过。
7. 调用 `share list` → `share create` 生成默认无密码访客分享链接。

**Agent 回复**：
```text
✓ 已创建协同项目「积分商城一期」（团队可见）并上传 V1.0 草稿！

- 项目地址：{{ENDPOINT}}/projects/<projectId>
- 当前版本：V1.0「初版方案」（草稿）
- 版本描述：
  - 【新增】积分兑换主流程 PRD 与交互原型
- 项目索引：已自动生成根目录 AGENTS.md（本地与服务端校验均通过）
- 分享链接：{{ENDPOINT}}/share/<shareId>
  直达 V1.0：{{ENDPOINT}}/share/<shareId>?version=<versionId>
  （默认无密码，后续更新内容刷新同一链接即可看；需要加密码随时告诉我。）

说明：上传已完成，网页预览尚未在浏览器中验证。做完后跟我说「申请定稿」即可。
```

---

## 样例 3：草稿迭代推送（自动归并补齐当前版本描述 + 复用已有分享链接）

**PM**：我刚补了风控拦截弹窗的交互和说明，帮我再传一版

**Agent 内部闭环**：
1. 检查 `AGENTS.md`（如有新增页面同步更新索引）。
2. `push --change-note "补充风控拦截弹窗交互与说明"`。
3. 对比本次真实 diff 与原版本描述，归并去重后自动调 `version edit` 回写草稿版本描述。
4. `share list` 命中已有链接直接复用。

**Agent 回复**：
```text
✓ 已推送到 V1.0「初版方案」（草稿，提交 4f8a12c9e102）。

我已顺手把本次改动合并更新到当前版本描述（不满意随时让我改）：
- 【新增】积分兑换主流程 PRD 与交互原型
- 【新增】高风险操作风控拦截弹窗交互与规则说明

分享链接（沿用原链接，刷新即见最新）：
  {{ENDPOINT}}/share/<shareId>?version=<versionId>
```

---

## 样例 4：给已有分享链接加密码 / 改密码（原地生效，不作废旧链接）

**PM**：把这个项目的分享链接加个 6 位随机密码

**Agent**：
调用 `share password <projectId> --random --json`（无需 `--rotate`，原链接地址不变）：
```text
✓ 已为分享链接设置访问密码（原链接地址不变，无需重发新链接）：

  链接：{{ENDPOINT}}/share/<shareId>
  密码：482915

（密码仅本次显示一次，请妥善保存；如需移除密码或作废换新链接随时告诉我。）
```

---

## 样例 5：普通成员（`member`）上传方案（分享无权时优雅降级给预览链接）

**PM（普通成员）**：把我负责的 V1.2 草稿推上去

**Agent**：
1. `push` 成功 → 自动更新版本描述 → `index-check` 通过。
2. 查分享收到 `403 forbidden_role` → 自动改调 `version preview-link <vid>` 拿到 1 小时在线预览地址。
3. 回复 PM：
```text
✓ 已推送到 V1.2「短信登录优化」（草稿）并更新版本描述。

- 站内项目页：{{ENDPOINT}}/projects/<projectId>
- 本版在线预览（1 小时有效）：<previewUrl>

提示：你当前是该项目普通成员，外部访客分享链接需由项目创建者或管理员在项目页顶部点「分享」开启（或把你设为项目管理员）。
```

---

## 样例 6：申请定稿与项目创建者审核

**PM（作者）**：V1.2 做完了，申请定稿

**Agent**：
1. 先跑 `version index-check` 确认通过，再跑 `version review` 读取 `rev` 与完整差异。
2. 整理最终去重后的版本描述展示给 PM 确认：
   > 最终描述整理如下，确认后我提交定稿申请：
   > - 【新增】短信验证码登录主流程与异常兜底
   > - 【调整】登录页按钮文案与倒计时提示
3. PM 确认后执行 `version submit <vid> --description "..." --expected-rev <rev> --json`：
   - 若 PM 是创建者，直接定稿（`result: "final"`）；
   - 若 PM 是普通成员，进入 `pending` 等待项目创建者审核（创建者后续说「审核 V1.2」时，Agent 先 `version review` 展示差异与冻结提交 SHA，经确认后带 `--expected-rev <rev>` 执行 `approve` 或 `return`）。

---

## 样例 7：拉取团队最新正式需求并对比真实业务变化

**PM**：拉取「积分商城一期」的最新正式需求，并告诉我相比 V1.0 业务规则和原型具体改了什么

**Agent**：
1. `list projects` + `list versions` 核对 V1.0 与最新正式版 `V1.2` 的完整 `headOid`。
2. 在干净目录执行 `pull` 拉取正式主线（不覆盖 PM 已有未提交工作），按 `AGENTS.md` 的 `readingOrder` 读取结构。
3. 调用 `scripts/compare-commits.mjs` 采集 V1.0 → V1.2 的只读真实 diff 证据。
4. 按「业务规则变化 / 原型交互变化 / 验收变化 / 包装调整」输出结构化对照表，标注对应文件路径与行，并诚实列出二进制附件或被截断范围（如有）。

---

## 样例 8：兼容旧普通上传项目 / 画板发版

**PM**：把这个 html-canvas 画板推到我之前的普通项目「AI 投顾 / 产品规格画板」

**Agent**：
1. 识别到目标项目 `kind: "upload"`，走普通上传兼容流程。
2. 检查根目录 `canvas.json` 含 `"format": "board/v1"` → 显式传 `--renderer html-canvas`。
3. `push` 成功，核对 `snapshot.rendererName === "html-canvas"` 与 `__computed.docs` 一致。
4. `share list <versionId>` 复用已有方案级链接（无则自动创建默认无密码链接），把版本号和分享链接回给 PM。
