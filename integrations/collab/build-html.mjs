#!/usr/bin/env node
// 把同目录 README.md（接入说明原稿）生成单文件 HTML「接入说明.html」，发给接入方用浏览器查看。
// 不依赖第三方包，只支持 README 用到的 Markdown 子集：标题、段落、引用、有序/无序列表（列表项内可含缩进代码块）、
// 表格（单元格内 \| 表示竖线）、围栏代码块、分隔线、行内代码/加粗/链接。
// 用法：node integrations/collab/build-html.mjs

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(DIR, "README.md");
const OUT = path.join(DIR, "接入说明.html");

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ------------------------------------------------------------------ 行内

function inline(raw) {
  const slots = [];
  const hold = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = raw.replace(/`([^`]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`));
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => hold(`<a href="${u}">${t}</a>`));
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  while (/\u0000\d+\u0000/.test(s)) s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)]);
  return s;
}

// ------------------------------------------------------------------ 块

const FENCE = /^(\s*)(`{3,})\s*(\S*).*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const ITEM = /^([-*]|\d+\.)\s+(.*)$/;
const isTableSep = (l) => /^\s*\|?\s*:?-{3,}/.test(l ?? "");
const startsBlock = (l, next) =>
  FENCE.test(l) || HEADING.test(l) || ITEM.test(l) || l.startsWith(">") || /^---+\s*$/.test(l) || (l.trim().startsWith("|") && isTableSep(next));

const toc = [];
let headingSeq = 0;

function splitRow(line) {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").replace(/\\\|/g, "\u0001").split("|");
  return cells.map((c) => c.replace(/\u0001/g, "|").trim());
}

function parse(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const ticks = fence[2];
      const lang = fence[3];
      const close = new RegExp(`^\\s*${ticks}\\s*$`);
      const body = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out.push(
        `<div class="code"><div class="code-bar"><span>${esc(lang || "text")}</span><button type="button" class="copy">复制</button></div>` +
          `<pre><code>${esc(body.join("\n"))}</code></pre></div>`,
      );
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      const level = h[1].length;
      const text = h[2].trim();
      if (level === 1) {
        out.push(`<h1>${inline(text)}</h1>`);
      } else {
        const id = `s${++headingSeq}`;
        if (level <= 3) toc.push({ level, id, text });
        out.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
      }
      i++;
      continue;
    }

    if (/^---+\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }

    if (line.startsWith(">")) {
      const quote = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) quote.push(lines[i].replace(/^>\s?/, ""));
      out.push(`<blockquote>${quote.map(inline).join("<br>")}</blockquote>`);
      continue;
    }

    if (line.trim().startsWith("|") && isTableSep(lines[i + 1])) {
      const head = splitRow(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].trim().startsWith("|"); i++) rows.push(splitRow(lines[i]));
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>` +
          `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
      );
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[1][0]);
      const items = [];
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || /\d/.test(m[1][0]) !== ordered) break;
        const body = [m[2]];
        for (i++; i < lines.length; i++) {
          const l = lines[i];
          if (/^\s{2,}\S/.test(l)) {
            body.push(l);
            continue;
          }
          if (!l.trim()) {
            const next = lines.slice(i + 1).find((x) => x.trim());
            if (next !== undefined && /^\s{2,}\S/.test(next)) {
              body.push("");
              continue;
            }
          }
          break;
        }
        while (i < lines.length && !lines[i].trim()) {
          const next = lines.slice(i).find((x) => x.trim());
          const nm = next === undefined ? null : ITEM.exec(next);
          if (nm && /\d/.test(nm[1][0]) === ordered) i++;
          else break;
        }
        const indent = Math.min(...body.slice(1).filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length), 99);
        const content = [body[0], ...body.slice(1).map((l) => l.slice(Math.min(indent, l.length)))];
        const blocks = parse(content);
        items.push(blocks.length === 1 && blocks[0].startsWith("<p>") ? blocks[0].slice(3, -4) : blocks.join(""));
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((x) => `<li>${x}</li>`).join("")}</${tag}>`);
      continue;
    }

    const para = [];
    for (; i < lines.length && lines[i].trim() && (para.length === 0 || !startsBlock(lines[i], lines[i + 1])); i++) para.push(lines[i].trim());
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out;
}

// ------------------------------------------------------------------ 页面

const md = readFileSync(SRC, "utf8");
const body = parse(md.split(/\r?\n/)).join("\n");
const title = (/^#\s+(.*)$/m.exec(md)?.[1] ?? "接入说明").trim();
const nav = toc
  .map((t) => `<a class="l${t.level}" href="#${t.id}">${inline(t.text)}</a>`)
  .join("\n");

const CSS = `
:root{--ink-900:#171717;--ink-700:#3f3f46;--ink-500:#71717a;--ink-300:#d4d4d8;--ink-200:#e4e4e7;--ink-100:#f4f4f5;--ink-50:#fafafa;--bg:#fff;--link:#2563eb;--code-bg:#f6f6f7;--warn-bg:#fffbeb;--warn:#92400e}
@media (prefers-color-scheme:dark){:root{--ink-900:#f4f4f5;--ink-700:#d4d4d8;--ink-500:#a1a1aa;--ink-300:#52525b;--ink-200:#3f3f46;--ink-100:#27272a;--ink-50:#1f1f22;--bg:#18181b;--link:#60a5fa;--code-bg:#202024;--warn-bg:#2a2416;--warn:#fcd34d}}
*{box-sizing:border-box}
html{scroll-padding-top:24px}
body{margin:0;background:var(--bg);color:var(--ink-700);font:15px/1.75 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
.layout{display:flex;max-width:1240px;margin:0 auto}
nav{position:sticky;top:0;align-self:flex-start;width:260px;flex:none;height:100vh;overflow:auto;padding:32px 16px 32px 24px;border-right:1px solid var(--ink-200);font-size:13px;line-height:1.5}
nav .brand{font-weight:600;color:var(--ink-900);margin:0 0 16px;font-size:14px}
nav a{display:block;color:var(--ink-500);text-decoration:none;padding:4px 8px;border-radius:6px}
nav a.l3{padding-left:20px;font-size:12.5px}
nav a:hover{color:var(--ink-900);background:var(--ink-100)}
nav a.on{color:var(--ink-900);background:var(--ink-100);font-weight:500}
main{flex:1;min-width:0;padding:40px 48px 96px;max-width:980px}
h1{font-size:28px;line-height:1.3;color:var(--ink-900);margin:0 0 16px;letter-spacing:-.01em}
h2{font-size:21px;color:var(--ink-900);margin:48px 0 12px;padding-top:8px;border-top:1px solid var(--ink-200)}
h3{font-size:16.5px;color:var(--ink-900);margin:32px 0 8px}
p{margin:10px 0}
a{color:var(--link)}
strong{color:var(--ink-900)}
blockquote{margin:0 0 24px;padding:12px 16px;background:var(--ink-50);border:1px solid var(--ink-200);border-radius:10px;color:var(--ink-500);font-size:14px}
ul,ol{padding-left:22px;margin:10px 0}
li{margin:4px 0}
hr{border:0;border-top:1px solid var(--ink-200);margin:48px 0 16px}
code{font:12.5px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--ink-100);border-radius:4px;padding:1px 5px;color:var(--ink-900);word-break:break-word}
.code{margin:12px 0;border:1px solid var(--ink-200);border-radius:10px;background:var(--code-bg);overflow:hidden}
.code-bar{display:flex;justify-content:space-between;align-items:center;padding:4px 8px 4px 14px;font-size:12px;color:var(--ink-500);border-bottom:1px solid var(--ink-200)}
.copy{font:inherit;color:var(--ink-500);background:none;border:1px solid transparent;border-radius:6px;padding:2px 8px;cursor:pointer}
.copy:hover{color:var(--ink-900);border-color:var(--ink-300)}
.copy:focus-visible{outline:2px solid var(--link);outline-offset:1px}
pre{margin:0;padding:12px 14px;overflow:auto}
pre code{background:none;padding:0;font-size:12.5px;white-space:pre;word-break:normal}
.table{overflow-x:auto;margin:12px 0;border:1px solid var(--ink-200);border-radius:10px}
table{border-collapse:collapse;width:100%;font-size:13px;line-height:1.6}
th,td{text-align:left;vertical-align:top;padding:8px 12px;border-bottom:1px solid var(--ink-200)}
th{background:var(--ink-50);color:var(--ink-900);font-weight:600;white-space:nowrap}
tr:last-child td{border-bottom:0}
td:first-child{white-space:nowrap}
.meta{font-size:12.5px;color:var(--ink-500);margin-top:56px}
@media (max-width:960px){nav{display:none}main{padding:28px 20px 72px}}
@media print{nav,.copy{display:none}main{max-width:none;padding:0}h2{break-after:avoid}.code,.table{break-inside:avoid}}
`;

const JS = `
document.querySelectorAll(".copy").forEach(function(b){b.addEventListener("click",function(){var t=b.closest(".code").querySelector("code").innerText;navigator.clipboard.writeText(t).then(function(){b.textContent="已复制";setTimeout(function(){b.textContent="复制"},1500)})})});
var links=[].slice.call(document.querySelectorAll("nav a"));var map={};links.forEach(function(a){map[a.getAttribute("href").slice(1)]=a});
var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){links.forEach(function(a){a.classList.remove("on")});var a=map[e.target.id];if(a)a.classList.add("on")}})},{rootMargin:"0px 0px -75% 0px"});
document.querySelectorAll("main h2[id],main h3[id]").forEach(function(h){io.observe(h)});
`;

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="layout">
<nav aria-label="目录">
<p class="brand">${esc(title)}</p>
${nav}
</nav>
<main>
${body}
<p class="meta">由 README.md 生成。示例脚本 quickstart.mjs 与本文件放在同一目录。</p>
</main>
</div>
<script>${JS}</script>
</body>
</html>
`;

writeFileSync(OUT, html);
console.log(`已生成 ${path.relative(process.cwd(), OUT)}（${Math.round(html.length / 1024)} KB，目录 ${toc.length} 项）`);
