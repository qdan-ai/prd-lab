#!/usr/bin/env node
// PRD-Lab 协同项目 · 工具接入示例（配套同目录 README.md）
//
// 只用 Node 18+ 内置能力与系统 git（2.31+），从零走一遍工具接入的完整流程：
//   能力探测 → 授权 → 建项目 → 建版本 → 推送 → 预检索引 → 申请即定稿 → 拉回正式内容 → 分享链接
//   → 开修订并定稿 → 新版本被抢先定稿后同步再定稿 →（可选）选人加成员、成员申请、创建者审核
//
// 用法：
//   node quickstart.mjs --server <主站地址> [--app <工具名>] [--no-open] [--keep]
// 环境变量：
//   PRDLAB_TOKEN         已有令牌时直接用，跳过浏览器授权
//   PRDLAB_MEMBER_TOKEN  第二个账号的令牌；提供时额外演示「成员申请 → 创建者审核」
//
// 令牌只从环境变量读，不接受命令行参数：命令行参数会出现在进程列表里。

import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

// ------------------------------------------------------------------ 参数与输出

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(`--${name}`);
const optionOf = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const SERVER = (optionOf("server") ?? process.env.PRDLAB_SERVER ?? "").replace(/\/+$/, "");
const APP = optionOf("app") ?? "接入示例";
const API = `${SERVER}/api/collab/v1`;

let stepNo = 0;
const step = (title) => console.log(`\n[${++stepNo}] ${title}`);
const info = (msg) => console.log(`    ${msg}`);
const short = (oid) => oid.slice(0, 12);

// ------------------------------------------------------------------ HTTP

class ApiError extends Error {
  constructor(status, body) {
    super(`HTTP ${status} ${body.error_code ?? ""}：${body.message ?? ""}`);
    this.status = status;
    this.code = body.error_code;
    this.details = body.details;
  }
}

/** 一个账号的接口调用器（token 为 null 时不带令牌）。path 以 / 开头时拼在 /api/collab/v1 后面，也可以传完整地址。 */
function apiClient(token) {
  return async function call(method, pathOrUrl, body) {
    const res = await fetch(pathOrUrl.startsWith("http") ? pathOrUrl : `${API}${pathOrUrl}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { message: text.slice(0, 200) }; // 反向代理的错误页等非 JSON 响应
    }
    if (!res.ok) throw new ApiError(res.status, data);
    return { status: res.status, data };
  };
}

/** 网络错误、503 与 repo_busy 用同一个请求体重试：requestId / opId 保证不会重复执行。 */
async function withRetry(run, times = 3) {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (e) {
      const retryable = !(e instanceof ApiError) || e.status === 503 || e.code === "repo_busy";
      if (!retryable || i >= times) throw e;
      await sleep(1000 * i);
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ 授权（浏览器 + 本机回调）

/** authorizeUrl 来自能力探测；app = 工具名（授权页按它显示），client = 本机名（令牌名「<app> on <client>」）。 */
async function authorize(authorizeUrl) {
  const state = randomBytes(16).toString("hex");
  let done;
  const received = new Promise((resolve) => (done = resolve));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname !== "/callback") return void res.writeHead(404).end();
    const token = url.searchParams.get("token");
    if (url.searchParams.get("state") !== state || !token?.startsWith("prd_")) {
      // state 不一致：可能是伪造的回调，丢弃并继续等
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("授权参数不匹配，请回到工具重新发起。");
      return;
    }
    res
      .writeHead(200, { "content-type": "text/html; charset=utf-8", connection: "close" })
      .end("<!doctype html><meta charset=utf-8><title>授权成功</title><p>授权成功，可以关闭此页，回到工具。</p>");
    done(token);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const cb = `http://127.0.0.1:${server.address().port}/callback`;
  const authUrl = `${authorizeUrl}?${new URLSearchParams({ cb, state, app: APP, client: os.hostname() })}`;
  info(`请在浏览器中登录并点「授权」：${authUrl}`);
  if (!hasFlag("no-open")) openBrowser(authUrl);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("5 分钟内没有完成授权")), 5 * 60_000);
  });
  try {
    return await Promise.race([received, timeout]);
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections?.();
  }
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  spawnSync(cmd, args, { stdio: "ignore" });
}

// ------------------------------------------------------------------ Git

/** 每次调用 git 时用环境变量注入令牌：只对 <主站>/git/ 生效，不落盘、不进命令行。 */
function gitEnv(token, me, gitUrlPrefix) {
  const email = me.email || `${me.id}@users.prd-lab.invalid`;
  return {
    ...process.env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${gitUrlPrefix}/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Bearer ${token}`,
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: me.name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: me.name,
    GIT_COMMITTER_EMAIL: email,
  };
}

function runGit(cwd, args, env) {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (r.status !== 0) {
    const e = new Error(`git ${args[0]} 失败`);
    e.output = (r.stderr || r.stdout || "").trim();
    throw e;
  }
  return r.stdout.trim();
}

/** 一个账号在本机的工作目录。版本分支名直接用版本卡片的 branch 字段。 */
function workspace(root, name, token, me, gitUrl, gitUrlPrefix) {
  const env = gitEnv(token, me, gitUrlPrefix);
  const dir = path.join(root, name);
  runGit(root, ["clone", "-q", gitUrl, dir], env);
  const git = (...args) => runGit(dir, args, env);
  return {
    dir,
    git,
    /** 切到某个版本分支（平台建版本时已创建） */
    checkoutVersion(version) {
      git("fetch", "-q", "origin");
      git("checkout", "-q", "-B", "work", `origin/${version.branch.replace("refs/heads/", "")}`);
    },
    write(files) {
      for (const [rel, content] of Object.entries(files)) {
        const file = path.join(dir, rel);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
    },
    read(rel) {
      const file = path.join(dir, rel);
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },
    /** 提交并只推这一条版本分支（不要 --all / --tags） */
    commitAndPush(version, message) {
      git("add", "-A");
      git("commit", "-q", "-m", message);
      git("push", "-q", "origin", `HEAD:${version.branch}`);
      return git("rev-parse", "HEAD");
    },
  };
}

// ------------------------------------------------------------------ 项目索引 AGENTS.md

const BEGIN = "<!-- prdlab:project-index:v1:begin -->";
const END = "<!-- prdlab:project-index:v1:end -->";

/** 只改 AGENTS.md 里的项目索引专节，其他内容原样保留；标记异常时不自动修改。 */
function upsertIndex(existing, index) {
  const section = [BEGIN, "## 项目索引", "", "```json prdlab-index", JSON.stringify(index, null, 2), "```", END].join("\n");
  if (existing === null) {
    return ["# 项目说明", "", "这里可以写给 Agent 的其他说明；PRD-Lab 只检查下面的项目索引专节。", "", section, ""].join("\n");
  }
  const count = (s) => existing.split(s).length - 1;
  if (count(BEGIN) === 0 && count(END) === 0) return `${existing.trimEnd()}\n\n${section}\n`;
  const b = existing.indexOf(BEGIN);
  const e = existing.indexOf(END);
  if (count(BEGIN) !== 1 || count(END) !== 1 || e < b) {
    throw new Error("AGENTS.md 的项目索引标记重复或顺序错乱，请用户手工整理后再试");
  }
  return existing.slice(0, b) + section + existing.slice(e + END.length);
}

/** versionId 可省略：省略后并行版本同步时不会因这一行冲突。 */
function indexOf({ projectId, introduction, workGoal, documents, demos = [] }) {
  return {
    format: "prdlab-index/1",
    projectId,
    introduction,
    workGoal,
    documents,
    demos,
    readingOrder: [...documents, ...demos].map((x) => x.path),
    constraints: [],
  };
}

// ------------------------------------------------------------------ 版本动作

async function versionDetail(call, vid) {
  return (await call("GET", `/versions/${vid}`)).data;
}

/** 申请前预检项目索引：创建者自己的版本申请即定稿，不合格会直接失败。 */
async function precheckIndex(call, vid) {
  const { data } = await call("GET", `/versions/${vid}/index-check`);
  if (!data.indexReport.ok) {
    throw new Error(`项目索引不合格：\n${data.indexReport.problems.map((p) => `  - ${p.message}`).join("\n")}`);
  }
  return data;
}

/**
 * 申请定稿。不传 description 沿用当前描述；传了整体替换。
 * 创建者自己的版本申请即定稿；结果为 executing 时轮询到定下来。
 */
async function submit(call, vid, description) {
  const d = await versionDetail(call, vid);
  const body = { expectedRev: d.version.rev, opId: randomUUID(), ...(description ? { description } : {}) };
  const { data } = await withRetry(() => call("POST", `/versions/${vid}/submit`, body));
  return data.result === "executing" ? waitSettled(call, vid) : data;
}

async function approve(call, vid) {
  const d = await versionDetail(call, vid);
  const body = { expectedRev: d.version.rev, opId: randomUUID() };
  const { data } = await withRetry(() => call("POST", `/versions/${vid}/approve`, body));
  return data.result === "executing" ? waitSettled(call, vid) : data;
}

async function waitSettled(call, vid) {
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const d = await versionDetail(call, vid);
    if (d.version.state !== "finalizing" && d.lastAttempt?.state !== "executing") {
      return { result: d.version.state, version: d.version };
    }
  }
  throw new Error("定稿超过 60 秒仍在处理中，请稍后在网页查看");
}

async function expectError(code, run) {
  try {
    await run();
  } catch (e) {
    if (e instanceof ApiError && e.code === code) return e;
    throw e;
  }
  throw new Error(`预期返回 ${code}，实际成功了`);
}

function expectPushRejected(run) {
  try {
    run();
  } catch (e) {
    const reason = (e.output ?? "").split("\n").filter((l) => l.startsWith("remote:")).map((l) => l.trim()).slice(0, 2);
    return reason.length ? reason.join(" / ") : (e.output ?? "").split("\n")[0];
  }
  throw new Error("预期推送被拒绝，实际成功了");
}

function check(cond, msg) {
  if (!cond) throw new Error(`核对失败：${msg}`);
  info(`✓ ${msg}`);
}

// ------------------------------------------------------------------ 主流程

async function main() {
  if (!SERVER) {
    console.error("用法：node quickstart.mjs --server <主站地址> [--app <工具名>] [--no-open] [--keep]");
    process.exit(2);
  }
  if (Number(process.versions.node.split(".")[0]) < 18) throw new Error("需要 Node 18 或更高版本");

  step("能力探测：服务端是否支持协同项目（不需要登录）");
  let meta;
  try {
    meta = (await apiClient(null)("GET", API)).data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) throw new Error("服务端没有开启协同项目（GET /api/collab/v1 返回 404）");
    throw e;
  }
  info(`契约版本 ${meta.contractVersion}；Git 地址前缀 ${meta.gitUrlPrefix}；单次推送上限 ${Math.round(meta.limits.maxPushBytes / 1024 / 1024)} MB`);

  step("授权：拿到个人令牌");
  const token = process.env.PRDLAB_TOKEN || (await authorize(meta.authorizeUrl));
  const lead = apiClient(token);
  const me = (await lead("GET", `${SERVER}/api/v1/me`)).data;
  info(`当前账号：${me.name}（${me.id}）`);

  step("新建项目（requestId 保证重发不重复建）");
  const stamp = new Date().toLocaleString("zh-CN", { hour12: false }).replace(/\//g, "-");
  const createBody = { name: `接入示例 ${stamp}`, visibility: "private", requestId: randomUUID() };
  const created = await lead("POST", "/projects", createBody);
  const replay = await lead("POST", "/projects", createBody);
  let project = created.data.project;
  check(created.status === 201 && replay.status === 200 && replay.data.project.id === project.id, "同一 requestId 重发返回同一个项目（201 → 200）");
  for (let i = 0; project.repoStatus === "initializing" && i < 30; i++) {
    await sleep(1000);
    project = (await lead("GET", `/projects/${project.id}`)).data.project;
  }
  if (project.repoStatus !== "ready") throw new Error(`仓库没有就绪：${project.repoStatus}`);
  const pid = project.id;
  info(`项目 ${project.name}（${pid}）`);
  info(`Git 地址 ${project.gitUrl}`);

  step("新建主版本 V1.0");
  const v1 = (
    await lead("POST", `/projects/${pid}/versions`, {
      name: "兑换主流程",
      number: "V1.0",
      goal: "完成积分兑换与订单页",
      description: [{ kind: "新增", text: "积分兑换商品" }],
    })
  ).data.version;
  info(`版本 ${v1.number}（${v1.id}），分支 ${v1.branch}，状态 ${v1.state}`);
  await expectError("number_conflict", () => lead("POST", `/projects/${pid}/versions`, { name: "重复", number: "v1.0" }));
  info("✓ 编号大小写不敏感：再建 v1.0 返回 number_conflict");

  step("clone，写内容，推到版本分支");
  const tmp = mkdtempSync(path.join(os.tmpdir(), "prdlab-quickstart-"));
  const ws = workspace(tmp, "lead", token, me, project.gitUrl, meta.gitUrlPrefix);
  ws.checkoutVersion(v1);
  const docs1 = [{ path: "docs/需求说明.md", title: "需求说明" }];
  const demos = [{ path: "demo/index.html", title: "兑换流程 Demo" }];
  ws.write({
    "docs/需求说明.md": "# 积分兑换\n\n用户用积分兑换商品，兑换后生成订单。\n\n- 兑换按钮文案：立即兑换\n",
    "demo/index.html": "<!doctype html><meta charset=utf-8><title>兑换</title><button>立即兑换</button>\n",
  });
  const v1First = ws.commitAndPush(v1, "V1.0：兑换主流程初稿（还没写项目索引）");
  let d1 = await versionDetail(lead, v1.id);
  check(d1.version.hasContent && d1.version.headOid === v1First, `推送成功，版本 headOid = 本地 HEAD（${short(v1First)}）`);
  const rejected = expectPushRejected(() => ws.git("push", "-q", "origin", "HEAD:refs/heads/main"));
  info(`✓ 直接推 main 被拒绝：${rejected}`);

  step("申请前预检项目索引 → 补上 AGENTS.md → 再预检");
  const missing = (await lead("GET", `/versions/${v1.id}/index-check`)).data;
  check(!missing.indexReport.ok, `没有索引时预检不通过：${missing.indexReport.problems[0]?.message}`);
  ws.write({
    "AGENTS.md": upsertIndex(ws.read("AGENTS.md"), indexOf({
      projectId: pid,
      introduction: "会员积分商城：用户用积分兑换商品",
      workGoal: "V1.0 完成兑换主流程与订单页",
      documents: docs1,
      demos,
    })),
  });
  const v1Head = ws.commitAndPush(v1, "V1.0：补充项目索引");
  const pre = await precheckIndex(lead, v1.id);
  check(pre.commitOid === v1Head, "补上索引后预检通过（检查的正是刚推的提交）");

  step("改版本信息（expectedRev 防覆盖）");
  d1 = await versionDetail(lead, v1.id);
  const staleRev = d1.version.rev;
  await lead("PATCH", `/versions/${v1.id}`, { goal: "完成积分兑换、订单页与兑换记录", expectedRev: staleRev });
  const conflict = await expectError("state_changed", () =>
    lead("PATCH", `/versions/${v1.id}`, { name: "用旧 rev 改", expectedRev: staleRev }),
  );
  info(`✓ 用旧的 rev 再改返回 state_changed（当前 rev=${conflict.details?.rev}），需重新读取`);

  step("申请定稿（创建者自己的版本：申请即定稿；不传描述则沿用当前描述）");
  const r1 = await submit(lead, v1.id);
  check(r1.result === "final" && r1.version.tagName === "release/V1.0", `V1.0 已定稿，标签 ${r1.version.tagName}`);
  check(r1.version.description.length === 1, "没传描述，原描述保留");

  step("拉回正式内容");
  ws.git("fetch", "-q", "origin", "main", "--tags");
  check(ws.git("rev-parse", "origin/main") === v1Head, "main 指向定稿提交");
  check(ws.git("rev-parse", "release/V1.0^{commit}") === v1Head, "标签 release/V1.0 指向同一提交");
  info(`标签说明：${ws.git("tag", "-l", "--format=%(contents:subject)", "release/V1.0")}`);
  project = (await lead("GET", `/projects/${pid}`)).data.project;
  check(project.official?.number === "V1.0", "项目 official 指向 V1.0");

  step("分享链接：按项目建一条访客链接");
  check((await lead("GET", `/projects/${pid}/share`)).data.share === null, "项目还没有分享链接");
  const share = (await lead("POST", `/projects/${pid}/share`, {})).data.share;
  info(`访客入口 ${share.url}（无密码；改密码 PATCH，撤销 DELETE）`);
  await expectError("share_already_exists", () => lead("POST", `/projects/${pid}/share`, {}));
  info("✓ 一个项目只能有一条有效链接：再建返回 share_already_exists");

  step("新建主版本 V2.0，并推一部分内容");
  const v2 = (await lead("POST", `/projects/${pid}/versions`, { name: "兑换记录", number: "V2.0", goal: "增加兑换记录页" })).data.version;
  ws.checkoutVersion(v2);
  const docs2 = [...docs1, { path: "docs/兑换记录.md", title: "兑换记录" }];
  ws.write({
    "docs/兑换记录.md": "# 兑换记录\n\n按时间倒序列出兑换过的商品。\n",
    "AGENTS.md": upsertIndex(ws.read("AGENTS.md"), indexOf({
      projectId: pid,
      introduction: "会员积分商城：用户用积分兑换商品",
      workGoal: "V2.0 增加兑换记录页",
      documents: docs2,
      demos,
    })),
  });
  ws.commitAndPush(v2, "V2.0：兑换记录初稿");
  info(`V2.0（${v2.id}）起步于 V1.0 的定稿内容`);

  step("基于 V1.0 开修订（不传编号，用平台默认），改完定稿");
  const fix = (
    await lead("POST", `/projects/${pid}/versions`, {
      name: "修正兑换按钮文案",
      sourceFinalId: v1.id,
      description: [{ kind: "修复", text: "按钮文案改为「确认兑换」" }],
    })
  ).data;
  info(`修订 ${fix.version.number}，目标线 ${fix.targetRef}`);
  ws.checkoutVersion(fix.version);
  ws.write({ "docs/需求说明.md": ws.read("docs/需求说明.md").replace("立即兑换", "确认兑换") });
  const fixHead = ws.commitAndPush(fix.version, `${fix.version.number}：修正按钮文案`);
  await precheckIndex(lead, fix.version.id);
  const rf = await submit(lead, fix.version.id);
  check(rf.result === "final", `${fix.version.number} 已定稿，main 前进到 ${short(fixHead)}`);

  step("V2.0 申请：被抢先定稿 → 同步目标线 → 再申请");
  const behind = await expectError("behind_target", () => submit(lead, v2.id));
  info(`✓ 返回 behind_target：${behind.message}`);
  const d2 = await versionDetail(lead, v2.id);
  ws.checkoutVersion(v2);
  ws.git("fetch", "-q", "origin", d2.targetRef);
  ws.git("merge", "-q", "--no-edit", "-m", `同步 ${d2.targetRef}`, "FETCH_HEAD");
  ws.git("push", "-q", "origin", `HEAD:${v2.branch}`);
  info(`已在本机合并 ${d2.targetRef} 并推送`);
  await precheckIndex(lead, v2.id);
  const r2 = await submit(lead, v2.id, [{ kind: "新增", text: "兑换记录页" }]);
  check(r2.result === "final", `V2.0 已定稿，标签 ${r2.version.tagName}`);
  ws.git("fetch", "-q", "origin", "main", "--tags");
  check(ws.git("show", "origin/main:docs/需求说明.md").includes("确认兑换"), "正式内容（main）同时包含 V2.0 和修订的改动");

  const memberToken = process.env.PRDLAB_MEMBER_TOKEN;
  if (memberToken) {
    step("（可选）选人加成员，成员申请，创建者审核");
    const member = apiClient(memberToken);
    const mm = (await member("GET", `${SERVER}/api/v1/me`)).data;
    const candidates = (await lead("GET", `/projects/${pid}/member-candidates`)).data.users;
    const pick = candidates.find((u) => u.id === mm.id && !u.isMember);
    check(Boolean(pick), `候选人列表里找到 ${mm.name}（共 ${candidates.length} 个账号）`);
    await lead("POST", `/projects/${pid}/members`, { userId: pick.id, role: "member" });
    info(`已把 ${pick.name} 加为成员`);
    const mp = (await member("GET", `/projects/${pid}`)).data.project;
    const v3 = (await member("POST", `/projects/${pid}/versions`, { name: "积分规则说明", number: "V3.0" })).data.version;
    const mws = workspace(tmp, "member", memberToken, mm, mp.gitUrl, meta.gitUrlPrefix);
    mws.checkoutVersion(v3);
    const docs3 = [...docs2, { path: "docs/积分规则.md", title: "积分规则" }];
    mws.write({
      "docs/积分规则.md": "# 积分规则\n\n消费 1 元得 1 积分。\n",
      "AGENTS.md": upsertIndex(mws.read("AGENTS.md"), indexOf({
        projectId: pid,
        introduction: "会员积分商城：用户用积分兑换商品",
        workGoal: "V3.0 补充积分规则",
        documents: docs3,
        demos,
      })),
    });
    mws.commitAndPush(v3, "V3.0：积分规则");
    await precheckIndex(member, v3.id);
    const pending = await submit(member, v3.id, [{ kind: "新增", text: "积分规则说明" }]);
    check(pending.result === "pending", `成员申请后进入待审核，索引检查 ${pending.indexReport?.ok ? "通过" : "有问题"}`);
    mws.write({ "docs/积分规则.md": "# 积分规则\n\n消费 1 元得 2 积分。\n" });
    mws.git("add", "-A");
    mws.git("commit", "-q", "-m", "待审核时再改");
    info(`✓ 待审核时推送被拒绝：${expectPushRejected(() => mws.git("push", "-q", "origin", `HEAD:${v3.branch}`))}`);
    await expectError("forbidden_role", () => approve(member, v3.id));
    info("✓ 成员不能审核（forbidden_role）");
    const r3 = await approve(lead, v3.id);
    check(r3.result === "final", `创建者通过，V3.0 已定稿，标签 ${r3.version.tagName}`);
  }

  step("完成");
  const list = (await lead("GET", `/projects/${pid}/versions`)).data.versions;
  for (const v of list) {
    info(`${v.number}  ${v.state}  ${v.name}`);
    for (const r of v.revisions) info(`  └ ${r.number}  ${r.state}  ${r.name}`);
  }
  info(`在网页查看：${SERVER}/projects/${pid}`);
  info(`访客链接：${share.url}`);
  if (hasFlag("keep")) info(`本地工作目录保留在 ${tmp}`);
  else rmSync(tmp, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(`\n✗ ${e.message}`);
  if (e.output) console.error(e.output);
  if (e.details) console.error(JSON.stringify(e.details));
  process.exit(1);
});
