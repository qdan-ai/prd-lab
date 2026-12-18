#!/usr/bin/env node
/**
 * 更新 G-canvas 只读查看器成品包：把 G-canvas 的 `npm run build:readonly` 产物（viewer/dist-readonly/）
 * 复制到 apps/preview/vendor/gcanvas-viewer/<版本>/，并把 current.json 指向它。
 *
 * 用法：
 *   node apps/preview/scripts/update-gcanvas-viewer.mjs <dist-readonly 目录> [--force] [--dry-run] [--keep=2 | --no-prune]
 *   （也可用环境变量 GCANVAS_VIEWER_DIST 给出目录）
 *
 * <版本> 取 bundle.json 的 gcanvasCommit 前 8 位。同一版本目录已存在且内容不同：默认拒绝（版本目录按不可变缓存），
 * 加 --force 才覆盖。默认仅保留最近 2 个版本（当前版 + 上一版用于快速回滚），自动清理更早的旧版本目录；
 * 可用 --keep=<N> 调整保留数或 --no-prune 跳过清理。
 * 更新后：git add -A apps/preview/vendor/gcanvas-viewer，核对后提交，再部署。
 */
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const vendorRoot = process.env.GCANVAS_VIEWER_DIR
  ? resolve(process.env.GCANVAS_VIEWER_DIR)
  : resolve(here, "../vendor/gcanvas-viewer");

// 与 lib/gcanvas-viewer.ts 的静态路由白名单保持一致：不在名单里的文件访客取不到，复制时就拦下
const SEGMENT_RE = /^[A-Za-z0-9_@~-][A-Za-z0-9_@~.-]*$/;
const EXTS = new Set(["js", "mjs", "css", "json", "woff2", "woff", "ttf", "png", "jpg", "jpeg", "gif", "webp", "svg", "ico"]);
const DEFAULT_KEEP = 2;

function fail(msg) {
  console.error(`update-gcanvas-viewer: ${msg}`);
  process.exit(1);
}

function parseArgs(argv) {
  let force = false;
  let dryRun = false;
  let noPrune = false;
  let keep = DEFAULT_KEEP;
  let positional = null;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--force") {
      force = true;
    } else if (a === "--dry-run") {
      dryRun = true;
    } else if (a === "--no-prune") {
      noPrune = true;
    } else if (a === "--keep" || a.startsWith("--keep=")) {
      const raw = a === "--keep" ? argv[++i] : a.slice("--keep=".length);
      if (raw === undefined || !/^[1-9]\d*$/.test(raw)) {
        fail(`--keep 需要正整数（如 --keep=2），收到：${raw ?? "(空)"}`);
      }
      keep = Number(raw);
    } else if (a.startsWith("--")) {
      fail(`未知参数：${a}`);
    } else if (positional === null) {
      positional = a;
    } else {
      fail(`多余的位置参数：${a}`);
    }
  }
  return { force, dryRun, noPrune, keep, positional };
}

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split("\\").join("/"));
    }
  };
  walk(dir);
  return out;
}

function digestOf(dir) {
  const h = createHash("sha256");
  for (const rel of listFiles(dir)) {
    h.update(rel + "\0");
    h.update(createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex") + "\n");
  }
  return h.digest("hex");
}

function readCurrentVersion(root) {
  const p = join(root, "current.json");
  if (!existsSync(p)) return null;
  try {
    const data = JSON.parse(readFileSync(p, "utf8"));
    return typeof data?.version === "string" && data.version.length > 0 ? data.version : null;
  } catch {
    return null;
  }
}

function listViewerBundles(root) {
  if (!existsSync(root)) return [];
  const entries = [];
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name);
    let st;
    try {
      st = lstatSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    const bundlePath = join(dir, "bundle.json");
    if (!existsSync(bundlePath)) continue;
    try {
      const b = JSON.parse(readFileSync(bundlePath, "utf8"));
      if (b?.name !== "gcanvas-viewer") continue;
      const parsedTime = typeof b.builtAt === "string" ? Date.parse(b.builtAt) : Number.NaN;
      entries.push({
        version: name,
        builtAtMs: Number.isFinite(parsedTime) ? parsedTime : Number.NEGATIVE_INFINITY,
      });
    } catch {
      continue;
    }
  }
  return entries;
}

function planPrune(root, { activeVersion, previousVersion, keep }) {
  const bundles = listViewerBundles(root);
  const existingSet = new Set(bundles.map((b) => b.version));
  const kept = new Set([activeVersion]);
  if (keep > 1 && previousVersion && previousVersion !== activeVersion && existingSet.has(previousVersion)) {
    kept.add(previousVersion);
  }
  const ordered = [...bundles].sort((a, b) => {
    if (b.builtAtMs !== a.builtAtMs) return b.builtAtMs - a.builtAtMs;
    return b.version.localeCompare(a.version);
  });
  for (const item of ordered) {
    if (kept.size >= keep) break;
    kept.add(item.version);
  }
  return ordered.filter((item) => !kept.has(item.version)).map((item) => item.version);
}

const { force, dryRun, noPrune, keep, positional } = parseArgs(process.argv.slice(2));
const rawSrc = positional ?? process.env.GCANVAS_VIEWER_DIST ?? "";
if (!rawSrc) {
  fail("缺少成品包目录参数（G-canvas 的 viewer/dist-readonly）");
}
const src = resolve(rawSrc);
if (!existsSync(join(src, "bundle.json"))) fail(`${src} 里没有 bundle.json，不是成品包目录`);

const bundle = JSON.parse(readFileSync(join(src, "bundle.json"), "utf8"));
if (bundle.name !== "gcanvas-viewer") fail(`bundle.json 的 name 不是 gcanvas-viewer：${bundle.name}`);
if (typeof bundle.gcanvasCommit !== "string" || !/^[0-9a-f]{8,40}$/.test(bundle.gcanvasCommit)) {
  fail("bundle.json 缺少合法的 gcanvasCommit");
}
for (const key of ["entry", "css"]) {
  if (typeof bundle[key] !== "string" || !existsSync(join(src, bundle[key]))) fail(`bundle.json 的 ${key} 指向的文件不存在`);
}

const files = listFiles(src);
const bad = files.filter((rel) => {
  const segs = rel.split("/");
  const ext = (rel.split(".").pop() ?? "").toLowerCase();
  return !segs.every((s) => SEGMENT_RE.test(s) && !s.includes("..")) || !rel.includes(".") || !EXTS.has(ext);
});
if (bad.length > 0) fail(`成品包里有静态路由不放行的文件（访客取不到）：\n  ${bad.slice(0, 10).join("\n  ")}`);

const version = bundle.gcanvasCommit.slice(0, 8);
const previousVersion = readCurrentVersion(vendorRoot);
const dest = join(vendorRoot, version);
const srcDigest = digestOf(src);
const total = files.reduce((n, rel) => n + statSync(join(src, rel)).size, 0);
console.log(`来源 ${src}\n版本 ${version}（G-canvas 提交 ${bundle.gcanvasCommit}，构建于 ${bundle.builtAt}）\n文件 ${files.length} 个，共 ${(total / 1048576).toFixed(1)} MB`);

if (existsSync(dest)) {
  if (digestOf(dest) === srcDigest) {
    console.log("版本目录已存在且内容一致，不重复复制");
  } else if (!force) {
    fail(`${dest} 已存在且内容不同；同一提交重新构建出了不同产物。确认要覆盖请加 --force`);
  }
}

const pruneCandidates = noPrune
  ? []
  : planPrune(vendorRoot, { activeVersion: version, previousVersion, keep });

if (dryRun) {
  if (noPrune) {
    console.log("[dry-run] 已指定 --no-prune，跳过旧版本清理");
  } else if (pruneCandidates.length > 0) {
    console.log(`[dry-run] 将清理旧版本（保留最近 ${keep} 版）：${pruneCandidates.join("、")}`);
  } else {
    console.log(`[dry-run] 无需清理旧版本（当前保留上限 ${keep} 版）`);
  }
  console.log("[dry-run] 不写入");
  process.exit(0);
}

if (!existsSync(dest) || digestOf(dest) !== srcDigest) {
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true, force: true });
  if (digestOf(dest) !== srcDigest) fail("复制后内容指纹与来源不一致");
  console.log(`已复制到 ${dest}`);
}
mkdirSync(vendorRoot, { recursive: true });
writeFileSync(join(vendorRoot, "current.json"), JSON.stringify({ version }, null, 2) + "\n");

if (!noPrune) {
  const toPrune = planPrune(vendorRoot, { activeVersion: version, previousVersion, keep });
  if (toPrune.length > 0) {
    for (const oldVer of toPrune) {
      const target = resolve(vendorRoot, oldVer);
      if (!target.startsWith(vendorRoot + sep) || oldVer === version) continue;
      rmSync(target, { recursive: true, force: true });
    }
    console.log(`已清理旧版本（保留最近 ${keep} 版）：${toPrune.join("、")}`);
  }
}

console.log(`current.json -> ${version}\n下一步：git add -A apps/preview/vendor/gcanvas-viewer，核对后提交`);
