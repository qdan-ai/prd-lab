import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { collabFinalAttempts, collabRepos, db } from "@prd-lab/core";
import { cleanupStaleLocks } from "../src/repo-ops";
import {
  addMember,
  bareGit,
  bareRevParse,
  cloneVersion,
  commitFiles,
  createUser,
  getVersionRow,
  indexFiles,
  initProject,
  newVersion,
  pushVersion,
  resetDb,
  rpc,
  spawnGateway,
  startGateway,
  tempDir,
  type GatewayProc,
  type TUser,
} from "./helpers";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

/**
 * AC-10：定稿事务各中断点故障注入 + 重启恢复（子进程模式，COLLAB_GW_TEST_FAULTS=1 时 SIGKILL 自身），
 * 以及恢复表的每一行。
 */

let dataDir: string;
let owner: TUser;
let carol: TUser;
const procs: GatewayProc[] = [];

beforeEach(async () => {
  await resetDb();
  dataDir = tempDir("recover");
  owner = await createUser("alice");
  carol = await createUser("carol");
});
afterEach(async () => {
  for (const p of procs.splice(0)) await p.stop();
});

async function gateway(env: Record<string, string> = {}): Promise<GatewayProc> {
  const p = await spawnGateway(dataDir, env);
  procs.push(p);
  return p;
}

/** 建项目、carol 的版本推送合格内容并申请（pending，rev=1），然后停掉 gateway。 */
async function preparePending() {
  const g = await gateway();
  const { pid, mainOid } = await initProject(g.port, owner);
  await addMember(pid, carol);
  const v = await newVersion(g.port, pid, carol, { number: "V1", baseOid: mainOid });
  const wc = await cloneVersion(g.port, pid, carol, v);
  const head = await commitFiles(wc, indexFiles(pid, v), "方案");
  expect((await pushVersion(wc, v)).code).toBe(0);
  const s = await rpc(g.port, "POST", `/repos/${pid}/versions/${v}/submit`, { actorId: carol.id, expectedRev: 0, description: [{ text: "描述" }] });
  expect(s.status).toBe(200);
  await g.stop();
  return { pid, mainOid, v, head };
}

const finalizeBody = (opId: string, expectedRev = 1) => ({ opId, actorId: owner.id, expectedRev, selfSubmit: false });

async function crashDuringFinalize(pid: string, v: string, point: string, opId: string): Promise<void> {
  const g = await gateway({ COLLAB_GW_TEST_FAULTS: "1", COLLAB_GW_TEST_CRASH_AT: point });
  await expect(rpc(g.port, "POST", `/repos/${pid}/versions/${v}/finalize`, finalizeBody(opId))).rejects.toThrow();
  await g.exited;
  const [a] = await db.select().from(collabFinalAttempts).where(eq(collabFinalAttempts.opId, opId));
  expect(a!.state).toBe("executing");
  expect((await getVersionRow(v)).state).toBe("finalizing");
}

async function attempt(opId: string) {
  const [a] = await db.select().from(collabFinalAttempts).where(eq(collabFinalAttempts.opId, opId));
  return a!;
}

async function repoStatus(pid: string) {
  const [r] = await db.select().from(collabRepos).where(eq(collabRepos.projectId, pid));
  return r!.status;
}

describe("AC-10 中断点：重启后要么完整定稿、要么完整失败退回", () => {
  it.each(["after-attempt", "after-mktag"])("%s：未生效 → 失败退回草稿；之后可重新申请并定稿", async (point) => {
    const { pid, mainOid, v, head } = await preparePending();
    await crashDuringFinalize(pid, v, point, "op-crash");
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(mainOid);

    const g = await gateway(); // 启动恢复
    expect((await attempt("op-crash")).state).toBe("failed");
    const row = await getVersionRow(v);
    expect(row).toMatchObject({ state: "draft", lastReason: "定稿过程中断，未生效，请重新申请" });
    expect(bareRevParse(dataDir, pid, "refs/tags/release/V1")).toBeNull();
    // 同 opId 重放返回失败结果
    const replay = await rpc(g.port, "POST", `/repos/${pid}/versions/${v}/finalize`, finalizeBody("op-crash"));
    expect(replay.body).toMatchObject({ state: "failed" });

    expect((await rpc(g.port, "POST", `/repos/${pid}/versions/${v}/submit`, { actorId: carol.id, expectedRev: row.rev, description: [{ text: "再次" }] })).status).toBe(200);
    const ok = await rpc(g.port, "POST", `/repos/${pid}/versions/${v}/finalize`, finalizeBody("op-retry", row.rev + 1));
    expect(ok.body).toMatchObject({ state: "done", newOid: head });
  });

  it("prepare/commit 之间：残留 *.lock 被清理，失败退回，之后定稿正常", async () => {
    const { pid, mainOid, v, head } = await preparePending();
    await crashDuringFinalize(pid, v, "after-prepare", "op-crash");
    const repo = path.join(dataDir, `${pid}.git`);
    expect(existsSync(path.join(repo, "refs/heads/main.lock"))).toBe(true);
    expect(existsSync(path.join(repo, "refs/tags/release/V1.lock"))).toBe(true);
    expect(existsSync(path.join(repo, "HEAD.lock"))).toBe(true); // main 是 HEAD 指向的分支，也会锁 HEAD
    // 残留锁会阻塞任何引用事务（评审已验证），这里直接确认
    expect(bareGit(dataDir, pid, ["update-ref", "refs/heads/main", mainOid, mainOid]).code).not.toBe(0);

    const g = await gateway();
    expect(existsSync(path.join(repo, "refs/heads/main.lock"))).toBe(false);
    expect(existsSync(path.join(repo, "refs/tags/release/V1.lock"))).toBe(false);
    expect(existsSync(path.join(repo, "HEAD.lock"))).toBe(false);
    expect((await attempt("op-crash")).state).toBe("failed");
    const row = await getVersionRow(v);
    expect(row.state).toBe("draft");
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(mainOid);

    await rpc(g.port, "POST", `/repos/${pid}/versions/${v}/submit`, { actorId: carol.id, expectedRev: row.rev, description: [{ text: "再次" }] });
    const ok = await rpc(g.port, "POST", `/repos/${pid}/versions/${v}/finalize`, finalizeBody("op-retry", row.rev + 1));
    expect(ok.body).toMatchObject({ state: "done", newOid: head });
  });

  it("4/5 之间（主站 RPC 超时但 gateway 已提交）：恢复补做第 5 步，最终显示定稿；同 opId 返回原结果", async () => {
    const { pid, v, head } = await preparePending();
    await crashDuringFinalize(pid, v, "after-commit", "op-crash");
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(head);
    const tagBefore = bareRevParse(dataDir, pid, "refs/tags/release/V1");

    const g = await gateway();
    expect((await attempt("op-crash")).state).toBe("done");
    expect((await getVersionRow(v)).state).toBe("final");
    const replay = await rpc(g.port, "POST", `/repos/${pid}/versions/${v}/finalize`, finalizeBody("op-crash"));
    expect(replay.body).toMatchObject({ state: "done", newOid: head, tagOid: tagBefore });
    expect(await repoStatus(pid)).toBe("ready");
  });
});

describe("AC-10 恢复表每一行", () => {
  it("目标线 = new、标签不存在 → 按记录重算出同一标签对象并补建", async () => {
    const { pid, v, head } = await preparePending();
    await crashDuringFinalize(pid, v, "after-commit", "op-1");
    const T = bareRevParse(dataDir, pid, "refs/tags/release/V1");
    expect(bareGit(dataDir, pid, ["update-ref", "-d", "refs/tags/release/V1"]).code).toBe(0);
    await gateway();
    expect(bareRevParse(dataDir, pid, "refs/tags/release/V1")).toBe(T);
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(head);
    expect((await attempt("op-1")).state).toBe("done");
    expect((await getVersionRow(v)).state).toBe("final");
  });

  it("目标线 = expected_old、标签 = T → 补推进目标线（CAS）", async () => {
    const { pid, mainOid, v, head } = await preparePending();
    await crashDuringFinalize(pid, v, "after-commit", "op-1");
    expect(bareGit(dataDir, pid, ["update-ref", "refs/heads/main", mainOid, head]).code).toBe(0);
    await gateway();
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(head);
    expect((await attempt("op-1")).state).toBe("done");
    expect((await getVersionRow(v)).state).toBe("final");
  });

  it("目标线 = expected_old、标签不存在 → 按失败处理（见中断点用例）；其他组合 → 项目 failed、停止写入", async () => {
    const { pid, v, head } = await preparePending();
    await crashDuringFinalize(pid, v, "after-commit", "op-1");
    const stray = bareGit(dataDir, pid, ["commit-tree", `${head}^{tree}`, "-p", head, "-m", "外来提交"]).stdout;
    expect(bareGit(dataDir, pid, ["update-ref", "refs/heads/main", stray, head]).code).toBe(0);
    const g = await gateway();
    expect(await repoStatus(pid)).toBe("failed");
    expect((await attempt("op-1")).state).toBe("executing");
    expect((await getVersionRow(v)).state).toBe("finalizing");
    const res = await fetch(`http://127.0.0.1:${g.port}/git/${pid}.git/info/refs?service=git-receive-pack`, {
      headers: { authorization: `Bearer ${carol.token}` },
    });
    expect(res.status).toBe(409);
    const again = await rpc(g.port, "POST", `/repos/${pid}/versions/${v}/finalize`, finalizeBody("op-2", 2));
    expect(again.body.error_code).toBe("repo_not_ready");
  });

  it("补做第 5 步遇到数据库约束冲突 → 不重试，转人工（项目 failed）", async () => {
    const { pid, v, head } = await preparePending();
    await crashDuringFinalize(pid, v, "after-commit", "op-1");
    const a = await attempt("op-1");
    await db.insert(collabFinalAttempts).values({
      ...a,
      id: randomUUID(),
      opId: "op-ghost",
      state: "done",
      createdAt: undefined,
      finishedAt: new Date(),
      versionIdDone: undefined,
    } as typeof collabFinalAttempts.$inferInsert);
    await gateway();
    expect(await repoStatus(pid)).toBe("failed");
    expect((await attempt("op-1")).state).toBe("executing");
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(head);
  });
});

describe("恢复的其他入口", () => {
  it("第 5 步写库失败返回 executing，POST /recover 补完；有在途写进程时不删残留锁；启动时清理无主残留锁", async () => {
    const hooks = { failStep5: true };
    const gw = await startGateway(dataDir, hooks);
    try {
      const { pid, mainOid } = await initProject(gw.port, owner);
      const v = await newVersion(gw.port, pid, owner, { number: "V1", baseOid: mainOid });
      const wc = await cloneVersion(gw.port, pid, owner, v);
      await commitFiles(wc, indexFiles(pid, v), "x");
      await pushVersion(wc, v);
      const r = await rpc(gw.port, "POST", `/repos/${pid}/versions/${v}/finalize`, {
        opId: "op-5",
        actorId: owner.id,
        expectedRev: 0,
        selfSubmit: true,
        description: [{ text: "d" }],
      });
      expect(r.body.state).toBe("executing");
      expect((await rpc(gw.port, "POST", `/repos/${pid}/versions/${v}/finalize`, { opId: "op-5", actorId: owner.id, expectedRev: 0, selfSubmit: true })).body.state).toBe("executing");
      hooks.failStep5 = false;
      expect((await rpc(gw.port, "POST", `/repos/${pid}/recover`)).body).toEqual({ checked: 1, completed: 1, failed: 0, frozen: 0 });
      expect((await getVersionRow(v)).state).toBe("final");

      // 在途写进程时跳过删锁
      const lockFile = path.join(dataDir, `${pid}.git`, "refs/heads/versions", "stale.lock");
      mkdirSync(path.dirname(lockFile), { recursive: true });
      writeFileSync(lockFile, "");
      const untrack = gw.ctx.locks.trackWriter(pid);
      expect(await cleanupStaleLocks(gw.ctx, pid)).toBeNull();
      expect(existsSync(lockFile)).toBe(true);
      untrack();
    } finally {
      await gw.close();
    }
    // 重启：启动恢复会清理所有仓库的残留锁
    await gateway();
    const leftovers = path.join(dataDir);
    const { readdirSync } = await import("node:fs");
    const pid = readdirSync(leftovers).find((n) => n.endsWith(".git"))!;
    expect(existsSync(path.join(dataDir, pid, "refs/heads/versions", "stale.lock"))).toBe(false);
  });
});
