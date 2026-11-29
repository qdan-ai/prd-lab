# 对话样例

下面是 7 个真实场景的对话样例（含首次发版、未登录引导、查询、新建项目、归档确认、画板再发一版复用链接、给已有链接加密码），演示 Claude 在这个 Skill 加载后会怎么回应。

> 除样例 2 外，所有样例都假设本会话已跑过 `prd doctor` 且通过。每个新会话首次触发本 skill 时，Claude 都会先跑一次 doctor（详见 SKILL.md "前置假设"段）。为简洁起见，示例只在样例 4 演示了 doctor，其他样例省略了重复的 doctor 步骤。

---

## 样例 1：典型发版三连

**用户**：把这个 demo 推到 PRD-Lab，老板要看

**Claude**：
```
我来帮你推送。先看下当前目录配置...

[运行 cat .prdrc.json]
{"projectName": "AI投顾", "versionName": "选好股 4.0"}

目标项目：「AI投顾」/「选好股 4.0」。这次有哪些改动？一句话总结即可。
```

**用户**：调整了顶栏布局，加了暗色模式

**Claude**：
```
[目录根上只有 index.html，无 canvas.json → renderer 选 default]
[运行 prd push --json --change-note "调整顶栏布局 + 加暗色模式" --renderer default]
解析结果：versionId = 5e2c..., snapshot.seqNo = 1, rendererName = null
[运行 prd share list 5e2c... --json]
解析结果：share = null（该方案还没建过分享）
[运行 prd share create 5e2c... --json]
解析结果：shareUrl = {{ENDPOINT}}/share/abc123, password = null（无密码）

✓ 已推送到 PRD-Lab！

  链接：{{ENDPOINT}}/share/abc123

（链接对应整个方案：之后再推新版本，刷新同一链接就能看到，还能切换历史版本。
  任何拿到链接的人都能查看，请勿公开转发；建议私聊老板。需要加密码可以告诉我。）
```

---

## 样例 2：未登录引导

**用户**：发到 PRD-Lab

**Claude**：
```
先做下环境自检...

[运行 prd doctor]
✗ ~/.prdrc 不存在或字段不全
  → 跑 'prd login' 完成 OAuth 授权

请先在终端跑 `prd login`，浏览器授权后 token 会自动写入 ~/.prdrc。完成后再跟我说一声，我接着推送。
```

---

## 样例 3：查询回溯

**用户**：上次 AI 投顾改了啥

**Claude**：
```
[运行 prd list projects --json]
找到「AI 投顾」项目，有 3 个方案：选好股 4.0 / 合规版 / 新手版。
你想看哪个？还是看所有方案的最新版本？
```

**用户**：选好股 4.0

**Claude**：
```
[运行 prd list snapshots <versionId> --json]

方案「选好股 4.0」的版本时间轴：

  v3  "4.0.4"  by 张三   2 小时前
      改动：调整了顶栏布局，添加暗色模式

  v2  by 张三            昨天 14:32
      改动：修复列表分页 bug

  v1  by 张三            3 天前
      改动：初版上线
```

---

## 样例 4：新建项目

**用户**：在 PRD-Lab 帮我建一个项目叫"AI 投顾"

**Claude**：
```
[运行 prd doctor]
✓ ~/.prdrc 存在 + endpoint 可达 + token 有效

[运行 prd project create "AI 投顾" --json]
解析结果：project.id = p_4f8a...（空项目，暂无方案）

✓ 已建空项目「AI 投顾」（暂无方案）。

接下来 cd 到 demo 目录，跟我说"把这个 demo 推到 AI 投顾"，我会自动建好首个方案并发版给老板。
```

---

## 样例 5：项目管理 + 二次确认

**用户**：把"试验场"项目删了

**Claude**：
```
[运行 prd list projects --json]
找到「试验场」项目（id: p_xyz789），下面有 2 个方案 / 共 5 个快照。

确认要归档整个「试验场」项目吗？归档后所有方案和快照都会软删（可在 web 上恢复，但 CLI 现在没有恢复命令）。
```

**用户**：确认

**Claude**：
```
[运行 prd project archive p_xyz789 --yes]
✓ 已归档项目 p_xyz789
```

---

## 样例 6：再推一版画板（方案已有分享链接）

**用户**：把最新的画板再发给老板

**Claude**：
```
[运行 prd doctor] → .prdrc.json (project=AI投顾 version=产品规格画板)
[根目录 canvas.json 含 "format": "board/v1"，配 blocks/ docs/ → renderer 选 html-canvas]
[运行 prd push --json --change-note "补充风控页交互" --renderer html-canvas]
解析结果：versionId = 5e2c..., snapshot.seqNo = 4, rendererName = "html-canvas",
          __computed.docs 与本地 docs/ 一致
[运行 prd share list 5e2c... --json]
解析结果：已有链接（无密码），shareUrl = {{ENDPOINT}}/share/abc123

✓ 已推送到 PRD-Lab，新版本 v4。

  链接：{{ENDPOINT}}/share/abc123

（还是之前那条链接，拿到的人刷新就能看到新版本，也能切回历史版本。
  任何拿到链接的人都能查看，请勿公开转发；建议私聊老板。需要加密码可以告诉我。）
```

> 方案已有链接时直接复用，不跑 `share create`，也不加 `--rotate`。
> 遇到 `duplicateOfActive = true`（内容与上次完全相同）也一样——链接不受影响，告知用户即可，
> 除非用户明确要 `--force-new` 强制新建版本。

---

## 样例 7：给已有链接加密码

**用户**：这个画板的链接加个密码

**Claude**：
```
[运行 prd share list 5e2c... --json]
解析结果：已有链接（无密码），shareUrl = {{ENDPOINT}}/share/abc123

加密码需要换一条新链接：旧链接 .../share/abc123 会立即失效，
之前发出去的人要重新拿新链接。确认换吗？
```

**用户**：确认

**Claude**：
```
[运行 prd share create 5e2c... --rotate --random --json]
解析结果：shareUrl = {{ENDPOINT}}/share/ghi789, password = 458912

✓ 已换成带密码的新链接！

  链接：{{ENDPOINT}}/share/ghi789
  密码：458912

（密码只显示这一次，请保存好；旧链接已失效。建议私聊老板不要群发。）
```

> 想用自定义密码而非随机的，把 `--random` 换成 `--password "<你的密码>"`（6-200 字符）。

---

## 样例 8：协同项目提交方案（还没有自己的版本）

**用户**：把方案提交上去

**Claude**：
```
[运行 prd doctor]
解析结果：工作目录 .prdrc.json（协同项目 选好股 5.0）→ 走工作流 D

[运行 prd list versions 7f3a... --json]
解析结果：你在该项目还没有草稿版本

这个协同项目里你还没有自己的版本，先建一个：
  1. 版本名称？
  2. 编号（如 V1.3）？
  3. 这一版的目标？
  4. 描述（每条一行，可标"新增 / 调整 / 修复"）？
```

**用户**：登录改版，V1.3，提升登录转化，新增短信登录；调整按钮文案

**Claude**：
```
[运行 prd version create 7f3a... "登录改版" --number V1.3 --goal "提升登录转化" --description "新增: 短信登录
调整: 按钮文案" --json]
[运行 prd push --json --change-note "短信登录初版" --version V1.3]
解析结果：kind=collab, number=V1.3, state=draft, commit=3c9e1a…

✓ 已提交到版本 V1.3「登录改版」（草稿），提交 3c9e1a2b4d5f。
做完后跟我说"申请定稿"。
```

---

## 样例 9：协同项目申请定稿与审核

**用户**：V1.3 做完了，申请定稿

**Claude**：
```
最终描述我整理成：
  - 【新增】短信验证码登录
  - 【调整】登录按钮文案改为"立即登录"
确认就提交申请？
```

**用户**：确认

**Claude**：
```
[运行 prd version submit 9b1c... --description "新增: 短信验证码登录
调整: 登录按钮文案改为「立即登录」" --json]
解析结果：result=pending，indexReport 提示 AGENTS.md 缺少项目索引专节

✓ 已申请定稿 V1.3，等项目创建者审核。
提醒：根目录 AGENTS.md 还没有项目索引，审核通过时会被退回，建议补上后再提交一次。
```

> 项目创建者说"审核 V1.3"时：先 `prd list versions <项目ID> --json` 找待审核版本，再 `prd version review <版本ID> --json` 看内容、冻结提交与 `rev`；复述"通过后成为正式内容并打标签"，确认后 `prd version approve <版本ID> --expected-rev <rev> --json`；退回用 `prd version return <版本ID> --expected-rev <rev> --reason "<原因>" --json`。返回 `state_changed` 就重新 review，不要去掉 `--expected-rev` 硬过。

---

## 注意事项

- 这些示例里 ID 都是占位（`5e2c...` / `p_xyz789` 等），实际跑时 Claude 会用真实 ID
- 进度信息（`[运行 ...]`、`解析结果：...`）是为了让你看明白 Claude 内部在跑什么，实际对话里 Claude 通常直接给结果
- 分享命令（`share list / create`）用的是方案 `versionId`，不是快照 `snapshot.id`
- 带密码的链接密码丢了只能 `prd share create <versionId> --rotate --random` 换新链接（后端不存明文，旧链接随之失效）；无密码链接没有密码可丢
