// pre-receive 钩子主体：由 git-gateway 派生的 http-backend → receive-pack 调用。
// 只经环境变量拿回调地址、密钥与推送会话 ID；gateway 在回调里取项目锁并查库，任一条不允许、
// 回调失败或超时都整批拒绝（退出码非 0）。
"use strict";
const { readFileSync } = require("node:fs");

const url = process.env.PRDLAB_HOOK_URL;
const secret = process.env.PRDLAB_HOOK_SECRET;
const pushId = process.env.PRDLAB_PUSH_ID;
const timeoutMs = Number(process.env.PRDLAB_HOOK_TIMEOUT_MS || "60000");

function deny(msg) {
  process.stderr.write(msg.endsWith("\n") ? msg : msg + "\n");
  process.exit(1);
}

if (!url || !secret || !pushId) deny("PRD-Lab 推送检查未配置，本次推送全部拒绝");

const updates = readFileSync(0, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [oldOid, newOid, ref] = line.split(" ");
    return { oldOid, newOid, ref };
  });

fetch(url, {
  method: "POST",
  headers: { "content-type": "application/json", "x-prdlab-hook-secret": secret },
  body: JSON.stringify({ pushId, updates }),
  signal: AbortSignal.timeout(timeoutMs),
})
  .then(async (res) => {
    if (!res.ok) deny("PRD-Lab 推送检查不可用，本次推送全部拒绝");
    const out = await res.json();
    if (!out.ok) deny(out.reason || "推送被拒绝");
    process.exit(0);
  })
  .catch(() => deny("PRD-Lab 推送检查不可用，本次推送全部拒绝"));
