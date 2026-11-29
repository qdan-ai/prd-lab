import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { collabFinalAttempts, collabRepos, collabVersions, db } from "@prd-lab/core";
import type { TestHooks } from "../src/context";
import type { Gateway } from "../src/server";
import {
  addMember,
  bareGit,
  bareRevParse,
  cloneVersion,
  commitFiles,
  createUser,
  getVersionRow,
  git,
  gitOk,
  indexFiles,
  initProject,
  newVersion,
  pushVersion,
  remoteUrl,
  resetDb,
  rpc,
  setVersionState,
  startGateway,
  tempDir,
  type TUser,
} from "./helpers";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let gw: Gateway;
let dataDir: string;
const hooks: TestHooks = {};
let owner: TUser;
let carol: TUser;
let dave: TUser;

beforeAll(async () => {
  dataDir = tempDir("flow");
  gw = await startGateway(dataDir, hooks);
});
afterAll(async () => {
  await gw?.close();
});
beforeEach(async () => {
  for (const k of Object.keys(hooks)) delete (hooks as Record<string, unknown>)[k];
  gw.ctx.config.lockTimeoutMs = 5000;
  await resetDb();
  owner = await createUser("alice");
  carol = await createUser("carol");
  dave = await createUser("dave");
});

const desc = (t: string) => [{ kind: "新增", text: t }];

function submit(pid: string, vid: string, actor: TUser, expectedRev: number, text = "最终描述") {
  return rpc(gw.port, "POST", `/repos/${pid}/versions/${vid}/submit`, { actorId: actor.id, expectedRev, description: desc(text) });
}

function finalize(pid: string, vid: string, actor: TUser, expectedRev: number, opts: { opId?: string; selfSubmit?: boolean; text?: string } = {}) {
  return rpc(gw.port, "POST", `/repos/${pid}/versions/${vid}/finalize`, {
    opId: opts.opId ?? `op-${randomUUID()}`,
    actorId: actor.id,
    expectedRev,
    selfSubmit: opts.selfSubmit ?? false,
    ...(opts.selfSubmit ? { description: desc(opts.text ?? "创建者自己的版本") } : {}),
  });
}

async function setup() {
  const { pid, mainOid } = await initProject(gw.port, owner);
  await addMember(pid, carol);
  await addMember(pid, dave);
  return { pid, mainOid };
}

describe("AC-2 两人各建版本、先后定稿、同步无无关历史", () => {
  it("A 先定稿；B 同步后申请并定稿，包含 A；B 推 A 的版本被拒", async () => {
    const { pid, mainOid } = await setup();
    const vA = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const vB = await newVersion(gw.port, pid, dave, { number: "V2", baseOid: mainOid });

    const wa = await cloneVersion(gw.port, pid, carol, vA);
    await commitFiles(wa, indexFiles(pid, vA), "A 第一次");
    expect((await pushVersion(wa, vA)).code).toBe(0);
    const headA = await commitFiles(wa, { "a.md": "A 第二次\n" }, "A 第二次");
    expect((await pushVersion(wa, vA)).code).toBe(0);

    const wb = await cloneVersion(gw.port, pid, dave, vB);
    await commitFiles(wb, { "b.md": "B\n" }, "B 第一次");
    expect((await pushVersion(wb, vB)).code).toBe(0);
    const intrude = await pushVersion(wb, vA, true);
    expect(intrude.code).not.toBe(0);
    expect(intrude.stderr).toMatch(/只有版本作者 carol 能推送/);
    expect(bareRevParse(dataDir, pid, `refs/heads/versions/${vA}`)).toBe(headA);

    expect((await submit(pid, vA, carol, 0)).status).toBe(200);
    const okA = await finalize(pid, vA, owner, 1);
    expect(okA.body.state).toBe("done");
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(headA);

    // B 落后：申请直接 behind_target
    const behind = await submit(pid, vB, dave, 0);
    expect(behind.status).toBe(409);
    expect(behind.body.error_code).toBe("behind_target");

    // B 同步：普通 merge，不出现无关历史
    await gitOk(wb, ["fetch", "-q", "origin"]);
    const merge = await git(wb, ["merge", "--no-edit", "origin/main"]);
    expect(merge.code).toBe(0);
    expect(merge.stderr).not.toMatch(/unrelated/);
    expect((await pushVersion(wb, vB)).code).toBe(0);
    const s = await submit(pid, vB, dave, 0);
    expect(s.status).toBe(200);
    const okB = await finalize(pid, vB, owner, 1);
    expect(okB.body.state).toBe("done");
    const main = bareRevParse(dataDir, pid, "refs/heads/main")!;
    expect(bareGit(dataDir, pid, ["merge-base", "--is-ancestor", headA, main]).code).toBe(0);
    expect(bareGit(dataDir, pid, ["ls-tree", "--name-only", main]).stdout.split("\n")).toEqual(expect.arrayContaining(["AGENTS.md", "a.md", "b.md"]));
  });

  it("已有本地历史的仓库首次接入：与平台初始提交合并一次（--allow-unrelated-histories）后可推送", async () => {
    const { pid, mainOid } = await setup();
    const v = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const local = tempDir("local");
    await gitOk(local, ["init", "-q", "-b", "work"]);
    await commitFiles(local, { "old.md": "本地历史\n" }, "本地第一次");
    await gitOk(local, ["remote", "add", "origin", remoteUrl(gw.port, pid, carol.token)]);
    await gitOk(local, ["fetch", "-q", "origin"]);
    expect((await git(local, ["merge", "--no-edit", "origin/main"])).code).not.toBe(0); // 没有共同祖先
    expect((await git(local, ["merge", "--no-edit", "--allow-unrelated-histories", "origin/main"])).code).toBe(0);
    expect((await pushVersion(local, v)).code).toBe(0);
  });
});

describe("AC-5 申请冻结", () => {
  it("待审核：冻结提交 = 当时分支头；作者再推送被拒；撤回后可再推送", async () => {
    const { pid, mainOid } = await setup();
    const v = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, carol, v);
    const head = await commitFiles(wc, { "x.md": "1\n" }, "c1");
    expect((await pushVersion(wc, v)).code).toBe(0);

    // 非作者不能申请；rev 不符 state_changed
    expect((await submit(pid, v, dave, 0)).body.error_code).toBe("forbidden_role");
    expect((await submit(pid, v, carol, 7)).body.error_code).toBe("state_changed");

    const r = await submit(pid, v, carol, 0, "冻结描述");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ versionId: v, state: "pending", submittedOid: head, rev: 1 });
    expect(r.body.indexReport.ok).toBe(false);
    const row = await getVersionRow(v);
    expect(row).toMatchObject({ state: "pending", submittedOid: head, rev: 1 });
    expect(row.description).toEqual(desc("冻结描述"));

    await commitFiles(wc, { "x.md": "2\n" }, "c2");
    const rejected = await pushVersion(wc, v);
    expect(rejected.code).not.toBe(0);
    expect(rejected.stderr).toMatch(/已申请定稿，撤回后再改/);
    expect((await submit(pid, v, carol, 1)).body.error_code).toBe("version_pending");

    // 撤回（主站条件更新 pending → draft）后可再推送
    await db.update(collabVersions).set({ state: "draft", rev: 2 }).where(eq(collabVersions.id, v));
    expect((await pushVersion(wc, v)).code).toBe(0);
  });
});

describe("AC-6 推送进行中申请（竞态注入）", () => {
  async function pushHeld(pid: string, v: string, wc: string) {
    let markLocked!: () => void;
    const locked = new Promise<void>((r) => (markLocked = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    hooks.onPushLocked = async () => {
      markLocked();
      await gate;
    };
    const head = await commitFiles(wc, { "race.md": randomUUID() }, "推送中");
    const push = pushVersion(wc, v);
    await locked;
    return { head, push, open };
  }

  it("申请等推送结束后执行，冻结值等于推送后的分支头", async () => {
    const { pid, mainOid } = await setup();
    const v = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, carol, v);
    const { head, push, open } = await pushHeld(pid, v, wc);

    let settled = false;
    const sub = submit(pid, v, carol, 0).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(settled).toBe(false); // 推送持锁，申请在等
    open();
    expect((await push).code).toBe(0);
    const r = await sub;
    expect(r.status).toBe(200);
    expect(r.body.submittedOid).toBe(head);
    expect(bareRevParse(dataDir, pid, `refs/heads/versions/${v}`)).toBe(head);
  });

  it("等待超时返回 repo_busy，版本不变", async () => {
    const { pid, mainOid } = await setup();
    const v = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, carol, v);
    const { push, open } = await pushHeld(pid, v, wc);
    gw.ctx.config.lockTimeoutMs = 300;
    const r = await submit(pid, v, carol, 0);
    expect(r.status).toBe(409);
    expect(r.body.error_code).toBe("repo_busy");
    open();
    expect((await push).code).toBe(0);
    expect((await getVersionRow(v)).state).toBe("draft");
  });
});

describe("推送持锁后中断（评审 O2）", () => {
  it("钩子放行后 receive-pack 被杀、留下引用锁：释放项目锁前清理，之后同一分支可再次推送", async () => {
    const { pid, mainOid } = await setup();
    const v = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, carol, v);
    const lockFile = path.join(dataDir, `${pid}.git`, "refs/heads/versions", `${v}.lock`);
    hooks.onPushLocked = async () => {
      writeFileSync(lockFile, ""); // 模拟 receive-pack 写引用途中被杀留下的锁
      const ps = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
      for (const line of ps.split("\n")) {
        if (line.includes("receive-pack") && line.includes(`${pid}.git`)) process.kill(Number(line.trim().split(/\s+/)[0]), "SIGKILL");
      }
    };
    await commitFiles(wc, { "a.md": "1\n" }, "被中断的推送");
    expect((await pushVersion(wc, v)).code).not.toBe(0);
    delete hooks.onPushLocked;
    // 项目锁释放（在清理之后）即可再次取得
    await gw.ctx.locks.withLock(pid, 5000, async () => {});
    expect(existsSync(lockFile)).toBe(false);
    const again = await pushVersion(wc, v);
    expect(again.code, again.stderr).toBe(0);
    expect(bareRevParse(dataDir, pid, `refs/heads/versions/${v}`)).toBe(await gitOk(wc, ["rev-parse", "HEAD"]));
  });
});

describe("AC-7 / AC-11 审核通过", () => {
  it("main 前进到冻结提交，附注标签说明为冻结描述；同 opId 重放只定稿一次；非创建者 forbidden_role", async () => {
    const { pid, mainOid } = await setup();
    const bob = await createUser("bob");
    await addMember(pid, bob, "admin");
    const v = await newVersion(gw.port, pid, carol, { number: "V1.3", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, carol, v);
    const head = await commitFiles(wc, indexFiles(pid, v), "方案");
    await pushVersion(wc, v);
    expect((await submit(pid, v, carol, 0, "登录页改版")).status).toBe(200);

    const denied = await finalize(pid, v, bob, 1);
    expect(denied.status).toBe(403);
    expect(denied.body.error_code).toBe("forbidden_role");
    expect((await finalize(pid, v, carol, 1)).body.error_code).toBe("forbidden_role");
    expect((await getVersionRow(v)).state).toBe("pending");

    const op = "op-approve-1";
    const r = await finalize(pid, v, owner, 1, { opId: op });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: "done", versionId: v, newOid: head, targetRef: "refs/heads/main", tagName: "release/V1.3" });
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(head);
    expect(bareGit(dataDir, pid, ["cat-file", "-t", "refs/tags/release/V1.3"]).stdout).toBe("tag");
    expect(bareRevParse(dataDir, pid, "refs/tags/release/V1.3")).toBe(r.body.tagOid);
    const show = bareGit(dataDir, pid, ["cat-file", "-p", "refs/tags/release/V1.3"]).stdout;
    expect(show).toContain("新增：登录页改版");
    expect(show).toContain("作者：carol");
    expect(show).toContain("审核：alice");
    expect((await getVersionRow(v)).state).toBe("final");
    const [repo] = await db.select().from(collabRepos).where(eq(collabRepos.projectId, pid));
    expect(repo!.stateRev).toBe(1);

    const replay = await finalize(pid, v, owner, 1, { opId: op });
    expect(replay.body).toEqual(r.body);
    expect(await db.select().from(collabFinalAttempts).where(eq(collabFinalAttempts.versionId, v))).toHaveLength(1);
    const conflict = await finalize(pid, v, carol, 1, { opId: op });
    expect(conflict.body.error_code).toBe("idempotency_conflict");

    // 定稿后不能再改
    expect((await submit(pid, v, carol, 2)).body.error_code).toBe("version_not_draft");
    expect((await finalize(pid, v, owner, 2)).body.error_code).toBe("state_changed");
  });
});

describe("AC-8 定稿执行中", () => {
  it("finalizing 时推送、申请、再次定稿均被拒（version_finalizing）", async () => {
    const { pid, mainOid } = await setup();
    const v = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, carol, v);
    await commitFiles(wc, { "a.md": "a" }, "a");
    await pushVersion(wc, v);
    await setVersionState(v, "finalizing");
    await commitFiles(wc, { "a.md": "b" }, "b");
    const p = await pushVersion(wc, v);
    expect(p.code).not.toBe(0);
    expect(p.stderr).toMatch(/定稿处理中/);
    expect((await submit(pid, v, carol, 1)).body.error_code).toBe("version_finalizing");
    expect((await finalize(pid, v, owner, 1)).body.error_code).toBe("version_finalizing");
  });
});

describe("AC-9 并行待审核", () => {
  it("通过 A 后通过 B：B 自动退回草稿；B 同步后重新申请可再次定稿", async () => {
    const { pid, mainOid } = await setup();
    const vA = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const vB = await newVersion(gw.port, pid, dave, { number: "V2", baseOid: mainOid });
    const wa = await cloneVersion(gw.port, pid, carol, vA);
    await commitFiles(wa, indexFiles(pid, vA), "A");
    await pushVersion(wa, vA);
    const wb = await cloneVersion(gw.port, pid, dave, vB);
    await commitFiles(wb, { "b.md": "B\n" }, "B");
    await pushVersion(wb, vB);
    expect((await submit(pid, vA, carol, 0)).status).toBe(200);
    expect((await submit(pid, vB, dave, 0)).status).toBe(200);

    expect((await finalize(pid, vA, owner, 1)).body.state).toBe("done");
    const failB = await finalize(pid, vB, owner, 1);
    expect(failB.body).toMatchObject({ state: "failed", failCode: "behind_target", failReason: "正式内容已更新，请同步后再申请" });
    const rowB = await getVersionRow(vB);
    expect(rowB).toMatchObject({ state: "draft", rev: 3, lastReason: "正式内容已更新，请同步后再申请" });
    expect(bareRevParse(dataDir, pid, "refs/tags/release/V2")).toBeNull();

    await gitOk(wb, ["fetch", "-q", "origin"]);
    await gitOk(wb, ["merge", "--no-edit", "origin/main"]);
    expect((await pushVersion(wb, vB)).code).toBe(0);
    expect((await submit(pid, vB, dave, 3)).status).toBe(200);
    const okB = await finalize(pid, vB, owner, 4);
    expect(okB.body.state).toBe("done");
    expect((await getVersionRow(vB)).state).toBe("final");
    const attempts = await db.select().from(collabFinalAttempts).where(eq(collabFinalAttempts.versionId, vB));
    expect(attempts.map((a) => a.state).sort()).toEqual(["done", "failed"]);
  });
});

describe("AC-12 创建者自己的版本免审", () => {
  it("申请即定稿；目标线已变时同样要求先同步", async () => {
    const { pid, mainOid } = await setup();
    const v1 = await newVersion(gw.port, pid, owner, { number: "V1", baseOid: mainOid });
    const v2 = await newVersion(gw.port, pid, owner, { number: "V2", baseOid: mainOid });
    const w1 = await cloneVersion(gw.port, pid, owner, v1);
    const head = await commitFiles(w1, indexFiles(pid, v1), "创建者方案");
    await pushVersion(w1, v1);

    expect((await submit(pid, v1, owner, 0)).body.error_code).toBe("validation_error");
    const r = await finalize(pid, v1, owner, 0, { selfSubmit: true, text: "免审描述" });
    expect(r.body).toMatchObject({ state: "done", newOid: head });
    const row = await getVersionRow(v1);
    expect(row).toMatchObject({ state: "final", submittedOid: head });
    expect(row.description).toEqual(desc("免审描述"));
    expect(bareGit(dataDir, pid, ["cat-file", "-p", "refs/tags/release/V1"]).stdout).toContain("免审");

    const w2 = await cloneVersion(gw.port, pid, owner, v2);
    await commitFiles(w2, indexFiles(pid, v2, "docs/v2.md"), "V2");
    await pushVersion(w2, v2);
    const behind = await finalize(pid, v2, owner, 0, { selfSubmit: true });
    expect(behind.body).toMatchObject({ state: "failed", failCode: "behind_target" });
    expect((await getVersionRow(v2)).state).toBe("draft");
  });
});

describe("AC-17 AGENTS.md 项目索引", () => {
  it("申请时只提示；通过时 index_invalid 退回并注明问题；补提交后可定稿", async () => {
    const { pid, mainOid } = await setup();
    const v = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, carol, v);
    const files = indexFiles(pid, v);
    delete files["docs/需求.md"]; // 索引引用了不存在的文件
    await commitFiles(wc, files, "缺文件");
    expect((await pushVersion(wc, v)).code).toBe(0); // 普通推送不检查
    const s = await submit(pid, v, carol, 0);
    expect(s.status).toBe(200);
    expect(s.body.indexReport.ok).toBe(false);
    expect(s.body.indexReport.problems[0]).toMatchObject({ code: "path_not_found", path: "docs/需求.md" });

    const f = await finalize(pid, v, owner, 1);
    expect(f.body).toMatchObject({ state: "failed", failCode: "index_invalid" });
    expect(f.body.failReason).toContain("docs/需求.md");
    const row = await getVersionRow(v);
    expect(row.state).toBe("draft");
    expect(row.lastReason).toContain("docs/需求.md");
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(mainOid);

    await commitFiles(wc, indexFiles(pid, v), "补文件");
    await pushVersion(wc, v);
    expect((await submit(pid, v, carol, row.rev)).body.indexReport.ok).toBe(true);
    expect((await finalize(pid, v, owner, row.rev + 1)).body.state).toBe("done");
  });
});
