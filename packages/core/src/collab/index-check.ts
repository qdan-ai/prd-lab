import type { IndexReport } from "./gateway-contract";

/**
 * AGENTS.md 项目索引检查（设计 P7）。纯函数：输入 AGENTS.md 文本（不存在传 null）与「路径是否存在」回调，输出 IndexReport。
 * 申请定稿时只提示；通过（定稿事务第 2 步）时不合格即失败退回。普通推送不检查。
 *
 * 专节格式：根目录 AGENTS.md 里由 begin/end marker 包住的唯一一节，内含一个 `## 项目索引` 标题和一个 ```json prdlab-index 代码块。
 * 检查项：marker 唯一且有序；字段齐全，简介、目标、资料、阅读顺序非空；相对路径不越界、大小写精确、文件存在；
 * versionId 可省略（并行版本都改这一行会在同步时冲突，2026-12-01 用户定）；写了必须是字符串；
 * readingOrder 只引用索引内（documents / demos）的入口。
 *
 * pathExists 由调用方按 Git 树精确匹配（区分大小写）实现；本函数只做格式与规则判断。
 */

export const INDEX_BEGIN_MARKER = "<!-- prdlab:project-index:v1:begin -->";
export const INDEX_END_MARKER = "<!-- prdlab:project-index:v1:end -->";
export const INDEX_FORMAT = "prdlab-index/1";
export const INDEX_HEADING = "## 项目索引";

export type IndexProblem = IndexReport["problems"][number];

function countOf(text: string, needle: string): number {
  let n = 0;
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** 规范化并校验索引里的相对路径；不合法返回 null。允许开头的 `./`，不允许绝对路径、反斜杠、`.`/`..` 段与空段。 */
export function normalizeIndexPath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let p = raw.trim();
  if (!p || p.includes("\\") || p.includes("\0")) return null;
  while (p.startsWith("./")) p = p.slice(2);
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return null;
  if (p.endsWith("/")) p = p.slice(0, -1);
  const segs = p.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return null;
  return p;
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

type Entry = { path: string; title: string };

export async function checkProjectIndex(
  agentsMd: string | null,
  pathExists: (path: string) => boolean | Promise<boolean>,
): Promise<IndexReport> {
  const problems: IndexProblem[] = [];
  const report = (): IndexReport => ({ ok: problems.length === 0, problems });

  if (agentsMd === null) {
    problems.push({ code: "agents_missing", message: "根目录缺少 AGENTS.md（需要包含项目索引专节）", path: "AGENTS.md" });
    return report();
  }

  const begins = countOf(agentsMd, INDEX_BEGIN_MARKER);
  const ends = countOf(agentsMd, INDEX_END_MARKER);
  if (begins === 0 && ends === 0) {
    problems.push({ code: "section_missing", message: "AGENTS.md 里没有项目索引专节", path: "AGENTS.md" });
    return report();
  }
  if (begins !== 1 || ends !== 1) {
    problems.push({ code: "marker_not_unique", message: "项目索引的开始/结束标记必须各出现一次（重复或缺失时请手工整理）", path: "AGENTS.md" });
    return report();
  }
  const b = agentsMd.indexOf(INDEX_BEGIN_MARKER);
  const e = agentsMd.indexOf(INDEX_END_MARKER);
  if (e < b) {
    problems.push({ code: "marker_order", message: "项目索引的结束标记出现在开始标记之前", path: "AGENTS.md" });
    return report();
  }
  const section = agentsMd.slice(b + INDEX_BEGIN_MARKER.length, e);

  if (!section.split(/\r?\n/).some((l) => l.trim() === INDEX_HEADING)) {
    problems.push({ code: "heading_missing", message: `项目索引专节缺少「${INDEX_HEADING}」标题`, path: "AGENTS.md" });
  }

  const blocks = [...section.matchAll(/^```json[ \t]+prdlab-index[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm)];
  if (blocks.length !== 1) {
    problems.push({
      code: blocks.length === 0 ? "block_missing" : "block_not_unique",
      message: blocks.length === 0 ? "项目索引专节缺少 ```json prdlab-index 代码块" : "项目索引专节只能有一个 ```json prdlab-index 代码块",
      path: "AGENTS.md",
    });
    return report();
  }

  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(blocks[0]![1]!);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    data = parsed as Record<string, unknown>;
  } catch {
    problems.push({ code: "json_invalid", message: "项目索引代码块不是合法的 JSON 对象", path: "AGENTS.md" });
    return report();
  }

  if (data.format !== INDEX_FORMAT) {
    problems.push({ code: "format_invalid", message: `format 必须是 ${INDEX_FORMAT}` });
  }
  if (!isNonEmptyString(data.projectId)) problems.push({ code: "field_missing", message: "缺少字段 projectId" });
  if (data.versionId !== undefined && typeof data.versionId !== "string") {
    problems.push({ code: "field_invalid", message: "versionId 写了就必须是字符串（也可以省略）" });
  }
  if (!isNonEmptyString(data.introduction)) problems.push({ code: "field_missing", message: "简介 introduction 不能为空" });
  if (!isNonEmptyString(data.workGoal)) problems.push({ code: "field_missing", message: "目标 workGoal 不能为空" });

  const entryPaths = new Set<string>();
  const checkEntries = async (key: "documents" | "demos", label: string, requireNonEmpty: boolean) => {
    const v = data[key];
    if (!Array.isArray(v)) {
      problems.push({ code: "field_missing", message: `缺少字段 ${key}（${label}列表）` });
      return;
    }
    if (requireNonEmpty && v.length === 0) problems.push({ code: "field_missing", message: `${label} ${key} 不能为空` });
    for (const item of v as unknown[]) {
      const ent = item as Partial<Entry> | null;
      if (!ent || typeof ent !== "object" || !isNonEmptyString(ent.path) || !isNonEmptyString(ent.title)) {
        problems.push({ code: "field_invalid", message: `${key} 的每一项都需要非空的 path 与 title` });
        continue;
      }
      const p = normalizeIndexPath(ent.path);
      if (!p) {
        problems.push({ code: "path_invalid", message: `路径不合法或越界：${ent.path}`, path: ent.path });
        continue;
      }
      entryPaths.add(p);
      if (!(await pathExists(p))) {
        problems.push({ code: "path_not_found", message: `文件不存在（注意大小写）：${p}`, path: p });
      }
    }
  };
  await checkEntries("documents", "资料", true);
  await checkEntries("demos", "Demo", false);

  const order = data.readingOrder;
  if (!Array.isArray(order) || order.length === 0) {
    problems.push({ code: "field_missing", message: "阅读顺序 readingOrder 不能为空" });
  } else {
    for (const item of order as unknown[]) {
      if (!isNonEmptyString(item)) {
        problems.push({ code: "field_invalid", message: "readingOrder 的每一项都必须是非空路径" });
        continue;
      }
      const p = normalizeIndexPath(item);
      if (!p) {
        problems.push({ code: "path_invalid", message: `路径不合法或越界：${item}`, path: item });
      } else if (!entryPaths.has(p)) {
        problems.push({ code: "reading_order_unknown", message: `readingOrder 引用了索引外的入口：${p}`, path: p });
      }
    }
  }

  const constraints = data.constraints;
  if (!Array.isArray(constraints) || !(constraints as unknown[]).every((c) => typeof c === "string")) {
    problems.push({ code: "field_missing", message: "constraints 必须是字符串数组（可以为空）" });
  }

  return report();
}
