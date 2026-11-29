import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { collabVersions, db, maintRef } from "@prd-lab/core";
import type { Gateway } from "../src/server";
import {
  addMember,
  bareGit,
  bareRevParse,
  cloneVersion,
  commitFiles,
  createUser,
  getVersionRow,
  gitOk,
  indexFiles,
  initProject,
  newVersion,
  pushVersion,
  resetDb,
  rpc,
  startGateway,
  tempDir,
  type TUser,
} from "./helpers";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let gw: Gateway;
let dataDir: string;
let owner: TUser;
let carol: TUser;
let dave: TUser;

beforeAll(async () => {
  dataDir = tempDir("maint");
  gw = await startGateway(dataDir);
});
afterAll(async () => {
  await gw?.close();
});
beforeEach(async () => {
  await resetDb();
  owner = await createUser("alice");
  carol = await createUser("carol");
  dave = await createUser("dave");
});

const desc = [{ kind: "修复", text: "订正" }];

async function selfFinal(pid: string, vid: string, files: Record<string, string>): Promise<string> {
  const wc = await cloneVersion(gw.port, pid, owner, vid);
  const head = await commitFiles(wc, files, `owner ${vid}`);
  expect((await pushVersion(wc, vid)).code).toBe(0);
  const r = await rpc(gw.port, "POST", `/repos/${pid}/versions/${vid}/finalize`, {
    opId: `op-${randomUUID()}`,
    actorId: owner.id,
    expectedRev: 0,
    selfSubmit: true,
    description: desc,
  });
  expect(r.body.state).toBe("done");
  return head;
}

async function submitAndApprove(pid: string, vid: string, author: TUser) {
  const s = await rpc(gw.port, "POST", `/repos/${pid}/versions/${vid}/submit`, { actorId: author.id, expectedRev: 0, description: desc });
  if (s.status !== 200) return { submit: s, final: null };
  const f = await rpc(gw.port, "POST", `/repos/${pid}/versions/${vid}/finalize`, { opId: `op-${randomUUID()}`, actorId: owner.id, expectedRev: 1, selfSubmit: false });
  return { submit: s, final: f };
}

describe("AC-13 维护线与防混入", () => {
  it("V1.3 仍是 main 最新时，修订走 main", async () => {
    const { pid, mainOid } = await initProject(gw.port, owner);
    await addMember(pid, carol);
    const v13 = await newVersion(gw.port, pid, owner, { number: "V1.3", baseOid: mainOid });
    const c13 = await selfFinal(pid, v13, indexFiles(pid, v13));
    const r1 = await newVersion(gw.port, pid, carol, { number: "V1.3.1", baseOid: c13, revisionOf: { seriesId: v13, sourceFinalId: v13 } });
    const wc = await cloneVersion(gw.port, pid, carol, r1);
    const fix = await commitFiles(wc, { "fix.md": "订正\n" }, "订正");
    await pushVersion(wc, r1);
    const { final } = await submitAndApprove(pid, r1, carol);
    expect(final!.body).toMatchObject({ state: "done", targetRef: "refs/heads/main", newOid: fix });
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(fix);
    expect(bareRevParse(dataDir, pid, maintRef(v13))).toBeNull();
  });

  it("main 已到 V1.4：V1.3.1 目标为维护线，起点 V1.3，不含 V1.4；后续修订沿维护线；混入 V1.4 → maint_contaminated", async () => {
    const { pid, mainOid } = await initProject(gw.port, owner);
    await addMember(pid, carol);
    await addMember(pid, dave);
    const v13 = await newVersion(gw.port, pid, owner, { number: "V1.3", baseOid: mainOid });
    const c13 = await selfFinal(pid, v13, indexFiles(pid, v13));
    const v14 = await newVersion(gw.port, pid, owner, { number: "V1.4", baseOid: c13 });
    const c14 = await selfFinal(pid, v14, { "v14.md": "V1.4 新功能\n" });
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(c14);

    // V1.3.1：首次建维护线
    const r1 = await newVersion(gw.port, pid, carol, { number: "V1.3.1", baseOid: c13, revisionOf: { seriesId: v13, sourceFinalId: v13 } });
    const w1 = await cloneVersion(gw.port, pid, carol, r1);
    const fix1 = await commitFiles(w1, { "fix.md": "订正 1\n" }, "订正 1");
    await pushVersion(w1, r1);
    const a = await submitAndApprove(pid, r1, carol);
    expect(a.final!.body).toMatchObject({ state: "done", targetRef: maintRef(v13), newOid: fix1, tagName: "release/V1.3.1" });
    expect(bareRevParse(dataDir, pid, maintRef(v13))).toBe(fix1);
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(c14);
    expect(bareGit(dataDir, pid, ["merge-base", "--is-ancestor", c14, "release/V1.3.1^{commit}"]).code).toBe(1);
    expect(bareGit(dataDir, pid, ["merge-base", "--is-ancestor", c13, "release/V1.3.1^{commit}"]).code).toBe(0);
    expect(bareGit(dataDir, pid, ["cat-file", "-p", "release/V1.3.1"]).stdout).toContain(`Prd-Lab-Target: ${maintRef(v13)}`);

    // V1.3.2：起点为系列当前定稿（V1.3.1），维护线已存在 → 沿维护线前进
    const r2 = await newVersion(gw.port, pid, dave, { number: "V1.3.2", baseOid: fix1, revisionOf: { seriesId: v13, sourceFinalId: r1 } });
    const w2 = await cloneVersion(gw.port, pid, dave, r2);
    const fix2 = await commitFiles(w2, { "fix2.md": "订正 2\n" }, "订正 2");
    await pushVersion(w2, r2);
    const b = await submitAndApprove(pid, r2, dave);
    expect(b.final!.body).toMatchObject({ state: "done", targetRef: maintRef(v13), newOid: fix2 });
    expect(bareRevParse(dataDir, pid, maintRef(v13))).toBe(fix2);

    // V1.3.3：作者把 main（含 V1.4）合进修订 → 申请即 maint_contaminated
    const r3 = await newVersion(gw.port, pid, carol, { number: "V1.3.3", baseOid: fix2, revisionOf: { seriesId: v13, sourceFinalId: r2 } });
    const w3 = await cloneVersion(gw.port, pid, carol, r3);
    await commitFiles(w3, { "fix3.md": "订正 3\n" }, "订正 3");
    await gitOk(w3, ["merge", "--no-edit", "origin/main"]);
    const dirty = await gitOk(w3, ["rev-parse", "HEAD"]);
    await pushVersion(w3, r3);
    const c = await submitAndApprove(pid, r3, carol);
    expect(c.submit.status).toBe(409);
    expect(c.submit.body.error_code).toBe("maint_contaminated");

    // 通过时同样拦截（直接构造已冻结的待审核状态）
    await db.update(collabVersions).set({ state: "pending", submittedOid: dirty, rev: 1 }).where(eq(collabVersions.id, r3));
    const f = await rpc(gw.port, "POST", `/repos/${pid}/versions/${r3}/finalize`, { opId: `op-${randomUUID()}`, actorId: owner.id, expectedRev: 1, selfSubmit: false });
    expect(f.body).toMatchObject({ state: "failed", failCode: "maint_contaminated" });
    expect((await getVersionRow(r3)).state).toBe("draft");
    expect(bareRevParse(dataDir, pid, maintRef(v13))).toBe(fix2);
    expect(bareRevParse(dataDir, pid, "refs/tags/release/V1.3.3")).toBeNull();
  });

  it("两个项目用相同编号定稿互不影响", async () => {
    const p1 = await initProject(gw.port, owner);
    const p2 = await initProject(gw.port, owner);
    const a = await newVersion(gw.port, p1.pid, owner, { number: "V1", baseOid: p1.mainOid });
    const b = await newVersion(gw.port, p2.pid, owner, { number: "V1", baseOid: p2.mainOid });
    await selfFinal(p1.pid, a, indexFiles(p1.pid, a));
    await selfFinal(p2.pid, b, indexFiles(p2.pid, b));
    expect(bareRevParse(dataDir, p1.pid, "refs/tags/release/V1")).not.toBeNull();
    expect(bareRevParse(dataDir, p2.pid, "refs/tags/release/V1")).not.toBeNull();
  });
});
