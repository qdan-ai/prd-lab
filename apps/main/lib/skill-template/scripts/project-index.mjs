#!/usr/bin/env node
// PRD-Lab AGENTS.md 项目索引本地校验与安全写入工具（纯 Node 内置模块，无网络/无凭证/不执行外部代码）
// 用法：
//   校验：node scripts/project-index.mjs --root <项目根目录> [--project <项目UUID>]
//   写入：node scripts/project-index.mjs --root <项目根目录> --config <索引JSON文件> --write [--project <项目UUID>]
import fs from "node:fs";
import path from "node:path";

const BEGIN = "<!-- prdlab:project-index:v1:begin -->";
const END = "<!-- prdlab:project-index:v1:end -->";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--write" || key === "--help") {
      out[key.slice(2)] = true;
      continue;
    }
    if (!["--root", "--config", "--project"].includes(key) || !argv[i + 1] || argv[i + 1].startsWith("--")) {
      throw new Error(`未知或不完整的参数：${key}`);
    }
    out[key.slice(2)] = argv[++i];
  }
  return out;
}

function findManagedSection(text) {
  const starts = [...text.matchAll(/<!-- prdlab:project-index:v1:begin -->/g)];
  const ends = [...text.matchAll(/<!-- prdlab:project-index:v1:end -->/g)];
  if (!starts.length && !ends.length) return null;
  if (starts.length !== 1 || ends.length !== 1 || ends[0].index < starts[0].index) {
    throw new Error("AGENTS.md 中的项目索引 begin/end 标记重复、缺失或顺序错乱；未修改任何文件，请手工整理");
  }
  return {
    start: starts[0].index,
    end: ends[0].index + END.length,
    body: text.slice(starts[0].index + BEGIN.length, ends[0].index),
  };
}

const isNonEmptyStr = (x) => typeof x === "string" && x.trim().length > 0;

function validateIndex(data, root, expectedProjectId) {
  const problems = [];
  const add = (message) => problems.push(message);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return ["项目索引必须是 JSON 对象"];
  }
  if (data.format !== "prdlab-index/1") add("format 必须为 prdlab-index/1");
  for (const key of ["projectId", "introduction", "workGoal"]) {
    if (!isNonEmptyStr(data[key])) add(`${key} 不能为空`);
  }
  if (expectedProjectId && data.projectId !== expectedProjectId) {
    add(`projectId (${data.projectId}) 与目标项目 (${expectedProjectId}) 不一致`);
  }
  if (data.versionId !== undefined && typeof data.versionId !== "string") {
    add("versionId 若填写必须为字符串（建议省略以避免并行版本冲突）");
  }

  const entries = new Set();
  function validFile(raw) {
    if (!isNonEmptyStr(raw)) return false;
    const p = raw.trim().replace(/^(\.\/)+/, "");
    if (
      /[\\\0]/.test(p) ||
      p.startsWith("/") ||
      /^[A-Za-z]:/.test(p) ||
      p.endsWith("/") ||
      p.split("/").some((s) => !s || s === "." || s === "..")
    ) {
      return false;
    }
    let current = root;
    for (const part of p.split("/")) {
      if (!fs.statSync(current).isDirectory()) return false;
      // 即使在 macOS / Windows 大小写不敏感文件系统上也强制精确匹配大小写（与 Git 树校验一致）
      if (!fs.readdirSync(current).includes(part)) return false;
      current = path.join(current, part);
      // 拒绝符号链接，避免跨目录越界或打包失效
      if (fs.lstatSync(current).isSymbolicLink()) return false;
    }
    return fs.statSync(current).isFile() ? p : false;
  }

  for (const key of ["documents", "demos"]) {
    if (!Array.isArray(data[key]) || (key === "documents" && data[key].length === 0)) {
      add(`${key} 必须是${key === "documents" ? "非空" : ""}数组`);
      continue;
    }
    for (const entry of data[key]) {
      if (!entry || typeof entry !== "object" || !isNonEmptyStr(entry.path) || !isNonEmptyStr(entry.title)) {
        add(`${key} 的每一项都必须包含非空 path 和 title`);
        continue;
      }
      let normalized = false;
      try {
        normalized = validFile(entry.path);
      } catch {
        normalized = false;
      }
      if (!normalized) add(`文件不存在、路径越界、大小写不匹配或为软链：${entry.path}`);
      else entries.add(normalized);
    }
  }

  if (!Array.isArray(data.readingOrder) || data.readingOrder.length === 0) {
    add("readingOrder 必须是非空数组");
  } else {
    for (const p of data.readingOrder) {
      const norm = isNonEmptyStr(p) ? p.trim().replace(/^(\.\/)+/, "") : "";
      if (!norm || !entries.has(norm)) add(`readingOrder 引用了未在 documents/demos 登记的路径：${String(p)}`);
    }
  }

  if (!Array.isArray(data.constraints) || !data.constraints.every((v) => typeof v === "string")) {
    add("constraints 必须是字符串数组（可为空数组）");
  }
  return problems;
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "用法: node project-index.mjs --root <目录> [--project <UUID>] [--config <索引.json> --write]\n不带 --write 时仅只读校验 AGENTS.md 或指定配置。",
    );
    process.exit(0);
  }
  if (!args.root) throw new Error("必须传 --root <项目根目录>");
  if (args.write && !args.config) throw new Error("--write 需要配合 --config <索引.json> 使用");

  const root = fs.realpathSync(path.resolve(args.root));
  if (!fs.statSync(root).isDirectory()) throw new Error("--root 必须是目录");
  const file = path.join(root, "AGENTS.md");
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) {
    throw new Error("AGENTS.md 不能是符号链接");
  }

  const original = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const section = findManagedSection(original);
  let data;
  if (args.config) {
    data = JSON.parse(fs.readFileSync(path.resolve(args.config), "utf8").replace(/^\uFEFF/, ""));
  } else {
    if (!section) throw new Error("AGENTS.md 缺少项目索引专节");
    if (!section.body.split(/\r?\n/).some((s) => s.trim() === "## 项目索引")) {
      throw new Error("项目索引专节缺少「## 项目索引」标题");
    }
    const blocks = [...section.body.matchAll(/^```json[ \t]+prdlab-index[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)];
    if (blocks.length !== 1) throw new Error("项目索引专节必须且只能包含一个 ```json prdlab-index 代码块");
    data = JSON.parse(blocks[0][1]);
  }

  const problems = validateIndex(data, root, args.project);
  if (problems.length > 0) {
    console.log(JSON.stringify({ ok: false, written: false, problems }, null, 2));
    process.exitCode = 1;
  } else {
    if (args.write) {
      const block = `${BEGIN}\n## 项目索引\n\n\`\`\`json prdlab-index\n${JSON.stringify(data, null, 2)}\n\`\`\`\n${END}`;
      const next = section
        ? original.slice(0, section.start) + block + original.slice(section.end)
        : original + (original ? "\n\n" : "") + block + "\n";
      // 写前复核，避免覆盖并发的本地修改
      const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      if (current !== original) throw new Error("校验期间 AGENTS.md 发生变化，请复核后重试");
      fs.writeFileSync(file, next, { encoding: "utf8", flag: fs.existsSync(file) ? "w" : "wx" });
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          written: !!args.write,
          root,
          projectId: data.projectId,
          documents: data.documents.length,
          demos: data.demos.length,
        },
        null,
        2,
      ),
    );
  }
} catch (error) {
  console.error(JSON.stringify({ ok: false, written: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
}
