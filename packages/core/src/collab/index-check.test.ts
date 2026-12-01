import { describe, expect, it } from "vitest";
import { checkProjectIndex, INDEX_BEGIN_MARKER, INDEX_END_MARKER, normalizeIndexPath } from "./index-check";

const files = new Set(["docs/需求.md", "docs/Flow.md", "demos/login/index.html"]);
const exists = (p: string) => files.has(p);

function agents(index: unknown, opts: { heading?: boolean; extraBegin?: boolean } = {}): string {
  return [
    "# 项目说明",
    "其他内容保持不变",
    INDEX_BEGIN_MARKER,
    opts.heading === false ? "" : "## 项目索引",
    "",
    "```json prdlab-index",
    typeof index === "string" ? index : JSON.stringify(index, null, 2),
    "```",
    INDEX_END_MARKER,
    opts.extraBegin ? INDEX_BEGIN_MARKER : "",
  ].join("\n");
}

const good = {
  format: "prdlab-index/1",
  projectId: "p1",
  versionId: "v1",
  introduction: "登录改版",
  workGoal: "一期上线",
  documents: [{ path: "docs/需求.md", title: "需求" }, { path: "./docs/Flow.md", title: "流程" }],
  demos: [{ path: "demos/login/index.html", title: "登录 Demo" }],
  readingOrder: ["docs/需求.md", "demos/login/index.html"],
  constraints: ["不改支付流程"],
};

describe("AGENTS.md 项目索引检查（P7 / AC-17）", () => {
  it("合格索引通过", async () => {
    expect(await checkProjectIndex(agents(good), exists)).toEqual({ ok: true, problems: [] });
  });
  it("缺 AGENTS.md / 缺专节", async () => {
    expect((await checkProjectIndex(null, exists)).problems[0]!.code).toBe("agents_missing");
    expect((await checkProjectIndex("# 只有说明", exists)).problems[0]!.code).toBe("section_missing");
  });
  it("marker 重复或交错", async () => {
    expect((await checkProjectIndex(agents(good, { extraBegin: true }), exists)).problems[0]!.code).toBe("marker_not_unique");
    const swapped = `${INDEX_END_MARKER}\n## 项目索引\n${INDEX_BEGIN_MARKER}`;
    expect((await checkProjectIndex(swapped, exists)).problems[0]!.code).toBe("marker_order");
  });
  it("缺标题、坏 JSON、缺代码块", async () => {
    expect((await checkProjectIndex(agents(good, { heading: false }), exists)).problems.map((p) => p.code)).toContain("heading_missing");
    expect((await checkProjectIndex(agents("{oops"), exists)).problems[0]!.code).toBe("json_invalid");
    const noBlock = `${INDEX_BEGIN_MARKER}\n## 项目索引\n${INDEX_END_MARKER}`;
    expect((await checkProjectIndex(noBlock, exists)).problems[0]!.code).toBe("block_missing");
  });
  it("字段缺失与空值", async () => {
    const r = await checkProjectIndex(agents({ ...good, format: "x", introduction: " ", documents: [], readingOrder: [], constraints: undefined }), exists);
    const codes = r.problems.map((p) => p.code);
    expect(r.ok).toBe(false);
    expect(codes).toContain("format_invalid");
    expect(codes.filter((c) => c === "field_missing").length).toBeGreaterThanOrEqual(4);
  });
  it("versionId 可省略（并行版本同步不再因这一行冲突）；写了必须是字符串；projectId 仍必填", async () => {
    const { versionId: _v, ...noVersion } = good;
    expect(await checkProjectIndex(agents(noVersion), exists)).toEqual({ ok: true, problems: [] });
    expect((await checkProjectIndex(agents({ ...good, versionId: 3 }), exists)).problems.map((p) => p.code)).toEqual(["field_invalid"]);
    const { projectId: _p, ...noProject } = good;
    expect((await checkProjectIndex(agents(noProject), exists)).problems.map((p) => p.code)).toEqual(["field_missing"]);
  });
  it("路径越界、大小写不符、文件不存在、阅读顺序引用索引外入口", async () => {
    const r = await checkProjectIndex(
      agents({
        ...good,
        documents: [{ path: "../secret.md", title: "x" }, { path: "docs/flow.md", title: "大小写错" }, { path: "/abs.md", title: "绝对" }],
        readingOrder: ["docs/需求.md"],
      }),
      exists,
    );
    const codes = r.problems.map((p) => p.code);
    expect(codes.filter((c) => c === "path_invalid").length).toBe(2);
    expect(r.problems).toContainEqual(expect.objectContaining({ code: "path_not_found", path: "docs/flow.md" }));
    expect(codes).toContain("reading_order_unknown");
  });
  it("路径规范化", () => {
    expect(normalizeIndexPath("./a/b.md")).toBe("a/b.md");
    expect(normalizeIndexPath("a/../b")).toBeNull();
    expect(normalizeIndexPath("a\\b")).toBeNull();
    expect(normalizeIndexPath("C:/x")).toBeNull();
  });
});
