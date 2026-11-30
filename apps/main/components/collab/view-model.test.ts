import { describe, expect, it } from "vitest";
import { suggestRevisionNumber as coreSuggest } from "@prd-lab/core";
import {
  agentPromptVersionId,
  canManageShares,
  cardActions,
  descriptionTag,
  cardNotes,
  collabErrorText,
  flattenCards,
  formatDescriptionText,
  needsPolling,
  parseDescriptionText,
  pullCommand,
  revisionBaseNumber,
  createdProjectNotice,
  resolveVisitorSelection,
  seriesCurrentFinalId,
  stateView,
  suggestRevisionNumber,
  takenNumbers,
  viewButton,
  type Viewer,
} from "./view-model";

import { ADMIN, card, group, MEMBER, OWNER } from "./test-fixtures";

const creator: Viewer = { userId: OWNER, isCreator: true, isMember: true };
const admin: Viewer = { userId: ADMIN, isCreator: false, isMember: true };
const member: Viewer = { userId: MEMBER, isCreator: false, isMember: true };
const outsider: Viewer = { userId: "u-out", isCreator: false, isMember: false };
const ready = { isSeriesCurrentFinal: false, repoReady: true };

describe("状态文案（P2）", () => {
  it("界面只有草稿 / 待审核 / 定稿；finalizing 显示待审核并标处理中", () => {
    expect(stateView("draft").label).toBe("草稿");
    expect(stateView("pending")).toMatchObject({ label: "待审核", processing: false });
    expect(stateView("finalizing")).toMatchObject({ label: "待审核", processing: true });
    expect(stateView("final").label).toBe("定稿");
    expect(stateView("abandoned").label).toBe("已放弃");
    expect(needsPolling({ state: "finalizing" })).toBe(true);
    expect(needsPolling({ state: "pending" })).toBe(false);
  });
});

describe("卡片流排序与主从分组", () => {
  it("保持服务端顺序（V1.10 在 V1.9 前），修订紧跟原卡并标 depth=1", () => {
    const v110 = card({ id: "a", number: "V1.10" });
    const v19 = card({ id: "b", number: "V1.9", state: "final", finalizedAt: "2026-11-01T00:00:00Z" });
    const r2 = card({ id: "c", number: "V1.9.2", kind: "revision", seriesId: "b", sourceFinalId: "b" });
    const r1 = card({ id: "d", number: "V1.9.1", kind: "revision", seriesId: "b", sourceFinalId: "b" });
    const rows = flattenCards([group(v110), group(v19, [r2, r1])], { showAbandoned: false });
    expect(rows.map((r) => [r.card.number, r.depth])).toEqual([
      ["V1.10", 0],
      ["V1.9", 0],
      ["V1.9.2", 1],
      ["V1.9.1", 1],
    ]);
    expect(rows[2]!.group.id).toBe("b");
  });

  it("已放弃的版本默认隐藏，可切换显示", () => {
    const a = card({ id: "a", state: "abandoned" });
    const f = card({ id: "f", state: "final", finalizedAt: "2026-11-01T00:00:00Z" });
    const ra = card({ id: "ra", kind: "revision", seriesId: "f", sourceFinalId: "f", state: "abandoned" });
    expect(flattenCards([group(a), group(f, [ra])], { showAbandoned: false }).map((r) => r.card.id)).toEqual(["f"]);
    expect(flattenCards([group(a), group(f, [ra])], { showAbandoned: true }).map((r) => r.card.id)).toEqual(["a", "f", "ra"]);
  });

  it("系列当前定稿 = 最近一次成功定稿（含修订）", () => {
    const p = card({ id: "p", state: "final", finalizedAt: "2026-11-01T00:00:00Z" });
    const r1 = card({ id: "r1", kind: "revision", seriesId: "p", state: "final", finalizedAt: "2026-11-05T00:00:00Z" });
    const r2 = card({ id: "r2", kind: "revision", seriesId: "p", state: "draft" });
    expect(seriesCurrentFinalId(group(p, [r2, r1]))).toBe("r1");
    expect(seriesCurrentFinalId(group(card({ state: "draft" })))).toBeNull();
  });

  it("修订默认编号 <父编号>.<序号>，跳过已占用（大小写不敏感）", () => {
    expect(suggestRevisionNumber("V1.3", [])).toBe("V1.3.1");
    expect(suggestRevisionNumber("V1.3", ["v1.3.1", "V1.3.2"])).toBe("V1.3.3");
    const g = [group(card({ number: "V2" }), [card({ number: "V2.1" })])];
    expect(takenNumbers(g)).toEqual(["V2", "V2.1"]);
  });
});

describe("描述标签（显示用）", () => {
  it("kind 原样；「短前缀＋冒号」拆成标签，原文不变", () => {
    expect(descriptionTag({ kind: "修复", text: "补差额" })).toEqual({ tag: "修复", text: "补差额" });
    expect(descriptionTag({ text: "优化：起飞" })).toEqual({ tag: "优化", text: "起飞" });
    expect(descriptionTag({ text: "注意: 先同步再申请" })).toEqual({ tag: "注意", text: "先同步再申请" });
    expect(descriptionTag({ text: "埋点 ： 补齐" })).toEqual({ tag: "埋点", text: "补齐" });
    expect(descriptionTag({ text: "V2：沿用旧规则" })).toEqual({ tag: "V2", text: "沿用旧规则" });
  });
  it("不当成标签：没有冒号、前缀过长或含空白标点、全是数字、网址、冒号后为空", () => {
    for (const text of ["普通一条", "这是一个很长的前缀：内容", "A B：内容", "页面，弹窗：内容", "12:30 开会", "周五10:00评审", "比例1:2展示", "https://example.com", "优化：", "：开头"]) {
      expect(descriptionTag({ text })).toEqual({ tag: null, text });
    }
  });
});

describe("按钮可见性（P6）", () => {
  it("审核只给项目创建者，且只在待审核（定稿处理中不再显示）", () => {
    const pending = card({ state: "pending" });
    expect(cardActions(pending, creator, ready).review).toBe(true);
    expect(cardActions(pending, admin, ready).review).toBe(false);
    expect(cardActions(pending, member, ready).review).toBe(false);
    expect(cardActions(card({ state: "finalizing" }), creator, ready).review).toBe(false);
  });

  it("作者的草稿：非创建者「申请定稿」，创建者自己的版本「定稿」（免审）", () => {
    expect(cardActions(card({ author: { id: MEMBER, name: "m" } }), member, ready).submit).toBe("申请定稿");
    expect(cardActions(card({ author: { id: OWNER, name: "o" } }), creator, ready).submit).toBe("定稿");
    // 别人的草稿：创建者也不能替作者申请
    expect(cardActions(card({ author: { id: MEMBER, name: "m" } }), creator, ready).submit).toBeNull();
  });

  it("撤回只给作者的待审核版本", () => {
    expect(cardActions(card({ state: "pending" }), member, ready).withdraw).toBe(true);
    expect(cardActions(card({ state: "pending" }), creator, ready).withdraw).toBe(false);
    expect(cardActions(card({ state: "draft" }), member, ready).withdraw).toBe(false);
  });

  it("放弃 / 恢复：作者或项目创建者；admin 只能动自己的", () => {
    const others = card({ author: { id: MEMBER, name: "m" } });
    expect(cardActions(others, creator, ready).abandon).toBe(true);
    expect(cardActions(others, admin, ready).abandon).toBe(false);
    expect(cardActions(card({ author: { id: ADMIN, name: "a" } }), admin, ready).abandon).toBe(true);
    expect(cardActions(card({ state: "final" }), member, ready).abandon).toBe(false);
    const abandoned = card({ state: "abandoned" });
    expect(cardActions(abandoned, creator, ready).resume).toBe(true);
    expect(cardActions(abandoned, admin, ready).resume).toBe(false);
    expect(cardActions(abandoned, member, ready).resume).toBe(true);
  });

  it("新增修订：任何成员，只在系列当前定稿卡上", () => {
    const f = card({ state: "final", author: { id: OWNER, name: "o" } });
    expect(cardActions(f, member, { isSeriesCurrentFinal: true, repoReady: true }).addRevision).toBe(true);
    expect(cardActions(f, member, { isSeriesCurrentFinal: false, repoReady: true }).addRevision).toBe(false);
  });

  it("编辑名称、目标与描述：只在草稿；作者改自己的，创建者与管理员改所有人的（与 PATCH 规则一致）", () => {
    const mine = card({ author: { id: MEMBER, name: "m" } });
    expect(cardActions(mine, member, ready).edit).toBe(true);
    expect(cardActions(mine, creator, ready).edit).toBe(true);
    expect(cardActions(mine, { ...admin, isAdmin: true }, ready).edit).toBe(true);
    expect(cardActions(card({ author: { id: OWNER, name: "o" } }), member, ready).edit).toBe(false);
    expect(cardActions(card({ author: { id: OWNER, name: "o" } }), { userId: "u-other", isCreator: false, isMember: false }, ready).edit).toBe(false);
    for (const state of ["pending", "finalizing", "final", "abandoned"] as const) {
      for (const v of [member, creator, { ...admin, isAdmin: true }]) {
        expect(cardActions(card({ state, author: { id: MEMBER, name: "m" } }), v, ready).edit).toBe(false);
      }
    }
    expect(cardActions(mine, member, { isSeriesCurrentFinal: false, repoReady: false }).edit).toBe(false);
  });

  it("非成员（team 可见）与仓库未就绪：一律没有操作", () => {
    const all = [card({ state: "draft", author: { id: "u-out", name: "x" } }), card({ state: "pending" }), card({ state: "final" })];
    for (const c of all) {
      expect(Object.values(cardActions(c, outsider, { isSeriesCurrentFinal: true, repoReady: true })).filter(Boolean)).toEqual([]);
      expect(Object.values(cardActions(c, creator, { isSeriesCurrentFinal: true, repoReady: false })).filter(Boolean)).toEqual([]);
    }
  });

  it("查看：没有内容时置灰「等待首次上传」", () => {
    expect(viewButton({ hasContent: true })).toEqual({ enabled: true, hint: null });
    expect(viewButton({ hasContent: false })).toEqual({ enabled: false, hint: "等待首次上传" });
  });

  it("分享管理 lead/admin；拉取命令只给有 Git 地址的成员；复制给 Agent 优先正式内容", () => {
    expect([canManageShares("lead"), canManageShares("admin"), canManageShares("member"), canManageShares(null)]).toEqual([true, true, false, false]);
    expect(pullCommand(null)).toBeNull();
    expect(pullCommand("http://h/git/p.git")).toBe("git clone http://h/git/p.git");
    const g = [group(card({ id: "first" }))];
    expect(agentPromptVersionId("off", g)).toBe("off");
    expect(agentPromptVersionId(null, g)).toBe("first");
    expect(agentPromptVersionId(null, [])).toBeNull();
  });
});

describe("卡片提示", () => {
  it("修订来源、维护线、落后、最近原因、定稿处理中", () => {
    const rev = card({ kind: "revision", sourceFinalId: "s" });
    expect(cardNotes(rev, "V1.3", "member").map((n) => n.text)).toEqual(["修订自 V1.3"]);
    expect(cardNotes({ ...rev, onMaintenance: true }, "V1.3", "member")[0]!.text).toBe("基于 V1.3 订正，不随新版更新");
    const draft = card({ behindTarget: true, lastReason: "缺少登录页" });
    expect(cardNotes(draft, null, "member").map((n) => n.testId)).toEqual(["collab-card-behind", "collab-card-reason"]);
    expect(cardNotes(card({ state: "finalizing" }), null, "member").map((n) => n.text)).toEqual(["定稿处理中"]);
    // 定稿后不再提示落后
    expect(cardNotes(card({ state: "final", behindTarget: true }), null, "member")).toEqual([]);
  });

  it("访客模式不出现退回原因与落后提示", () => {
    const draft = card({ behindTarget: true, lastReason: "缺少登录页", kind: "revision" });
    expect(cardNotes(draft, "V1", "visitor").map((n) => n.testId)).toEqual(["collab-card-source"]);
  });
});

describe("版本描述文本", () => {
  it("一行一条，识别「新增：/调整：/修复：」与列表符号，往返一致", () => {
    const items = parseDescriptionText("新增：验证码登录\n- 调整: 文案统一\n\n  修复：误点提交  \n其他说明");
    expect(items).toEqual([
      { kind: "新增", text: "验证码登录" },
      { kind: "调整", text: "文案统一" },
      { kind: "修复", text: "误点提交" },
      { text: "其他说明" },
    ]);
    expect(parseDescriptionText(formatDescriptionText(items))).toEqual(items);
    expect(parseDescriptionText("新增：")).toEqual([]);
  });
});

describe("访客选版（?version=）", () => {
  const f = card({ id: "f", state: "final" });
  const r = card({ id: "r", kind: "revision", seriesId: "f", sourceFinalId: "f" });
  const ab = card({ id: "ab", state: "abandoned" });
  const groups = [group(f, [r]), group(ab)];
  it("无参数 → 列表；有效 → 该版本（含修订）；无效或已放弃 → 回列表", () => {
    expect(resolveVisitorSelection(groups, null)).toEqual({ mode: "list" });
    expect(resolveVisitorSelection(groups, "")).toEqual({ mode: "list" });
    expect(resolveVisitorSelection(groups, "f")).toMatchObject({ mode: "version", card: { id: "f" } });
    expect(resolveVisitorSelection(groups, "r")).toMatchObject({ mode: "version", card: { id: "r" } });
    expect(resolveVisitorSelection(groups, "ab")).toEqual({ mode: "back" });
    expect(resolveVisitorSelection(groups, "other-project")).toEqual({ mode: "back" });
  });
});

describe("错误文案", () => {
  it("服务端中文说明优先，否则按错误码", () => {
    expect(collabErrorText({ error_code: "number_conflict", message: "编号 V1 已被本项目的其他版本使用" })).toBe("编号 V1 已被本项目的其他版本使用");
    expect(collabErrorText({ error_code: "behind_target", message: "behind" })).toBe("正式内容已更新，请同步后再申请");
    expect(collabErrorText({ error_code: "forbidden_role" })).toBe("没有权限执行此操作");
    expect(collabErrorText(null)).toBe("操作没有成功，请稍后再试");
  });
});

describe("验收修复", () => {
  it("P-11 修订默认编号以系列主版本编号为基础，取同系列下一个未占用序号；与 core 规则一致", () => {
    const p = card({ id: "p10", number: "V1.0", state: "final", finalizedAt: "2026-11-01T00:00:00Z" });
    const r1 = card({ id: "r101", number: "V1.0.1", kind: "revision", seriesId: "p10", sourceFinalId: "p10", state: "final", finalizedAt: "2026-11-05T00:00:00Z" });
    const groups = [group(p, [r1])];
    expect(revisionBaseNumber(groups, r1)).toBe("V1.0");
    expect(revisionBaseNumber(groups, p)).toBe("V1.0");
    const taken = takenNumbers(groups);
    expect(suggestRevisionNumber(revisionBaseNumber(groups, r1), taken)).toBe("V1.0.2");
    for (const [base, t] of [["V1.0", taken], ["V1.3", ["v1.3.1", "V1.3.2"]], ["2", []]] as const) {
      expect(suggestRevisionNumber(base, t)).toBe(coreSuggest(base, new Set(t.map((x) => x.normalize("NFC").toLowerCase()))));
    }
  });

  it("P-8 仓库初始化失败时不报「协同项目已创建」", () => {
    expect(createdProjectNotice("failed")).toBeNull();
    expect(createdProjectNotice("ready")).toBe("协同项目已创建");
    expect(createdProjectNotice("initializing")).toBe("协同项目已创建");
  });
});
