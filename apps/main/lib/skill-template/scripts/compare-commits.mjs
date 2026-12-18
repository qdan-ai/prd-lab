#!/usr/bin/env node
// PRD-Lab 本地只读 Git 差异证据采集工具（不联网、不改仓库、不执行外部 diff 程序）
// 用法：
//   node scripts/compare-commits.mjs --repo <仓库根> --base <完整SHA> --head <完整SHA> --out <新报告.json>
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--help") {
      opts.help = true;
      continue;
    }
    if (
      !["--repo", "--base", "--head", "--out", "--max-file-bytes", "--max-total-bytes"].includes(argv[i]) ||
      !argv[i + 1] ||
      argv[i + 1].startsWith("--")
    ) {
      throw new Error(`未知或不完整的参数：${argv[i]}`);
    }
    opts[argv[i].slice(2)] = argv[++i];
  }
  return opts;
}

function parseLimit(value, fallback) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > 16 * 1024 * 1024) {
    throw new Error("字节上限必须是 1 到 16777216 之间的整数");
  }
  return n;
}

function samePath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "用法: node compare-commits.mjs --repo <仓库根> --base <完整SHA> --head <完整SHA> --out <新文件.json> [--max-file-bytes 131072] [--max-total-bytes 1048576]",
    );
    process.exit(0);
  }
  for (const k of ["repo", "base", "head", "out"]) {
    if (!opts[k]) throw new Error(`必须传 --${k}`);
  }
  for (const k of ["base", "head"]) {
    if (!/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(opts[k])) {
      throw new Error(`${k} 必须是已核实的完整提交 SHA（40 或 64 位十六进制），不能传移动分支名`);
    }
  }

  const repo = fs.realpathSync(path.resolve(opts.repo));
  const fileLimit = parseLimit(opts["max-file-bytes"], 131072);
  const totalLimit = parseLimit(opts["max-total-bytes"], 1048576);

  function git(args, maxBuffer = 4 * 1024 * 1024, allowOverflow = false) {
    const r = spawnSync("git", ["--no-pager", "-c", "core.quotePath=false", ...args], {
      cwd: repo,
      encoding: "utf8",
      maxBuffer,
      timeout: 30000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1" },
    });
    if (allowOverflow && r.error?.code === "ENOBUFS") return { text: r.stdout || "", overflow: true };
    if (r.error || r.status !== 0) {
      throw new Error(`git ${args[0]} 失败：${(r.error?.message || r.stderr || r.stdout).slice(0, 1200)}`);
    }
    return { text: r.stdout || "", overflow: false };
  }

  const actualRoot = fs.realpathSync(git(["rev-parse", "--show-toplevel"]).text.trim());
  if (!samePath(actualRoot, repo)) {
    throw new Error("--repo 必须是目标项目自身的 Git 根目录，拒绝外层工作区仓库");
  }

  const out = path.resolve(opts.out);
  const parent = fs.realpathSync(path.dirname(out));
  const actualOut = path.join(parent, path.basename(out));
  const rel = path.relative(repo, actualOut);
  if (rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel))) {
    throw new Error("差异报告必须写到项目仓库目录之外，避免污染提交");
  }
  if (fs.existsSync(out)) throw new Error("输出文件已存在，请换一个新的报告文件名");

  const base = git(["rev-parse", "--verify", `${opts.base}^{commit}`]).text.trim();
  const head = git(["rev-parse", "--verify", `${opts.head}^{commit}`]).text.trim();
  const common = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames"];
  const tokens = git([...common, "--name-status", "-z", base, head, "--"]).text.split("\0");
  const files = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i++];
    if (!status) break;
    if (/^[RC]/.test(status)) {
      const oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (newPath === undefined) throw new Error("重命名/复制记录格式异常");
      files.push({ status, oldPath, path: newPath });
    } else {
      const p = tokens[i++];
      if (p === undefined) throw new Error("文件状态记录格式异常");
      files.push({ status, path: p });
    }
  }

  let bytesUsed = 0;
  for (const file of files) {
    const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
    const stats = git([...common, "--numstat", base, head, "--", ...paths]).text;
    file.numstat = stats.trimEnd();
    file.binary = /^-\t-\t/m.test(stats);
    if (file.binary) {
      file.patch = "";
      file.truncated = false;
      file.unreviewedReason = "二进制文件无法仅凭 Git diff 判断业务语义，需用专用解析或视觉对比工具核对";
      continue;
    }
    if (bytesUsed >= totalLimit) {
      file.patch = "";
      file.truncated = true;
      file.unreviewedReason = "已达总差异采集预算上限";
      continue;
    }
    const max = Math.min(fileLimit, totalLimit - bytesUsed);
    const result = git([...common, "--unified=5", base, head, "--", ...paths], Math.max(65536, max + 65536), true);
    const buf = Buffer.from(result.text, "utf8");
    file.truncated = result.overflow || buf.length > max;
    file.patch = buf.subarray(0, max).toString("utf8");
    if (file.truncated) file.unreviewedReason = "单文件差异已截断，宣称全覆盖前请单独查看省略部分";
    bytesUsed += Math.min(buf.length, max);
  }

  const report = {
    format: "prd-lab-diff-evidence/1",
    createdAt: new Date().toISOString(),
    repo,
    base,
    head,
    direction: "base -> head",
    limits: { fileBytes: fileLimit, totalBytes: totalLimit },
    fileCount: files.length,
    hasUnreviewedContent: files.some((f) => f.binary || f.truncated),
    note: "仅包含原始文件差异证据，不含自动业务结论；可能包含内部文档正文，请勿外传。",
    files,
  };
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  console.log(
    JSON.stringify(
      { ok: true, out, base, head, fileCount: files.length, hasUnreviewedContent: report.hasUnreviewedContent },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
}
