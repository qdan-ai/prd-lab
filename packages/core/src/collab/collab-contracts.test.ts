import { describe, expect, it } from "vitest";
import { compareVersionNumbers, normalizeVersionNumber, suggestRevisionNumber, numberKeyOf } from "./number";
import { MAIN_REF, maintRef, parseCollabRef, releaseTagRef, versionBranchRef } from "./refs";
import { computeTargetLine } from "./target";
import { actionAllowed, authorCanPush } from "./state";
import { issueCollabPreviewSig, verifyCollabPreviewSig } from "../hmac-token/collab";

const V = "11111111-2222-4333-8444-555555555555";
const S = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("编号（AC-24）", () => {
  it("合法编号规范化，唯一键大小写不敏感", () => {
    expect(normalizeVersionNumber(" V1.3 ")).toEqual({ ok: true, number: "V1.3", numberKey: "v1.3" });
    expect(numberKeyOf("V1.3")).toBe(numberKeyOf("v1.3"));
    expect(normalizeVersionNumber("登录改版-一期").ok).toBe(true);
  });
  it.each(["", "  ", "a/b", "v1..2", "v1.lock", ".v1", "v1.", "@", "a b", "x:y", "a@{b"])("拒绝非法编号 %j", (n) => {
    expect(normalizeVersionNumber(n).ok).toBe(false);
  });
  it("修订默认 <父编号>.<序号>，跳过已占用", () => {
    expect(suggestRevisionNumber("V1.3", new Set())).toBe("V1.3.1");
    expect(suggestRevisionNumber("V1.3", new Set(["v1.3.1", "v1.3.2"]))).toBe("V1.3.3");
  });
  it("number-order/1 倒序：V1.10 > V1.9，正式 > 预发布，数字型 > 文字型", () => {
    const list = ["V1.9", "试验2", "V1.10", "1.2-rc.10", "1.2", "1.2-rc.2", "2.0", "试验10"];
    const desc = [...list].sort((a, b) => compareVersionNumbers(b, a));
    expect(desc).toEqual(["2.0", "V1.10", "V1.9", "1.2", "1.2-rc.10", "1.2-rc.2", "试验10", "试验2"]);
    expect(compareVersionNumbers("1.99999999999999999999", "1.9")).toBe(1);
  });
});

describe("引用命名", () => {
  it("拼接与解析一致，非 UUID 一律 other", () => {
    expect(parseCollabRef(versionBranchRef(V))).toEqual({ kind: "version", versionId: V });
    expect(parseCollabRef(maintRef(S))).toEqual({ kind: "maint", seriesId: S });
    expect(parseCollabRef(MAIN_REF)).toEqual({ kind: "main" });
    expect(parseCollabRef(releaseTagRef("V1.3"))).toEqual({ kind: "release", number: "V1.3" });
    expect(parseCollabRef("refs/heads/versions/not-a-uuid").kind).toBe("other");
    expect(parseCollabRef("refs/heads/foo").kind).toBe("other");
    expect(() => versionBranchRef("../x")).toThrow();
  });
});

describe("目标线（D7）", () => {
  const base = { seriesId: S, mainOid: "a".repeat(40) };
  it("主版本 → main", () => {
    expect(computeTargetLine({ ...base, kind: "primary", seriesFinalOid: null, maintOid: null })).toMatchObject({ ref: MAIN_REF, createsMaint: false });
  });
  it("修订：main 仍是本系列定稿 → main", () => {
    expect(computeTargetLine({ ...base, kind: "revision", seriesFinalOid: "a".repeat(40), maintOid: null })).toMatchObject({ ref: MAIN_REF });
  });
  it("修订：main 已前进 → 首次建维护线，起点 = 系列定稿", () => {
    expect(computeTargetLine({ ...base, kind: "revision", seriesFinalOid: "b".repeat(40), maintOid: null })).toEqual({
      ref: maintRef(S), currentOid: null, baseOid: "b".repeat(40), createsMaint: true,
    });
  });
  it("修订：维护线已存在 → 一直走维护线", () => {
    expect(computeTargetLine({ ...base, kind: "revision", seriesFinalOid: "a".repeat(40), maintOid: "c".repeat(40) })).toMatchObject({
      ref: maintRef(S), currentOid: "c".repeat(40), createsMaint: false,
    });
  });
});

describe("状态", () => {
  it("只有草稿可推送；动作与状态对应", () => {
    expect(authorCanPush("draft")).toBe(true);
    for (const s of ["pending", "finalizing", "final", "abandoned"] as const) expect(authorCanPush(s)).toBe(false);
    expect(actionAllowed("approve", "pending")).toBe(true);
    expect(actionAllowed("approve", "finalizing")).toBe(false);
    expect(actionAllowed("withdraw", "finalizing")).toBe(false);
  });
});

describe("预览签名（T7）", () => {
  it("签发与校验；pid/oid 不符、过期、篡改都拒绝", () => {
    process.env.HMAC_SECRET ??= "test-secret";
    const oid = "d".repeat(40);
    const sig = issueCollabPreviewSig({ pid: S, oid, sub: { kind: "user", userId: V }, origin: "http://main" }, 60, 1000);
    expect(verifyCollabPreviewSig(sig, { pid: S, oid }, 1001)).toMatchObject({ ok: true });
    expect(verifyCollabPreviewSig(sig, { pid: S, oid: "e".repeat(40) }, 1001)).toEqual({ ok: false, reason: "mismatch" });
    expect(verifyCollabPreviewSig(sig, { pid: S, oid }, 2000)).toMatchObject({ ok: false, reason: "expired" });
    expect(verifyCollabPreviewSig(sig.slice(0, -2) + "xx", { pid: S, oid }, 1001)).toMatchObject({ ok: false, reason: "bad_signature" });
  });
});
