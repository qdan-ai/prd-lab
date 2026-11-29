import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  MAIN_REF,
  ZERO_OID,
  collabFinalAttempts,
  collabRepos,
  collabVersions,
  computeTargetLine,
  db,
  getCollabMembership,
  isUuid,
  maintRef,
  projects,
  releaseTagName,
  versionBranchRef,
  type CollabFinalAttempt,
  type CollabVersion,
  type DescriptionItem,
  type FinalizeResponse,
  type GatewayErrorCode,
  type RecoverResponse,
  type SubmitResponse,
  type TargetLine,
} from "@prd-lab/core";
import { fault, inProjectLock, repoDir, type Ctx } from "./context";
import { GatewayFail, MSG, formatFailReason, parseFailReason } from "./errors";
import { cleanupStaleLocks, indexReportAt, platformWrite, PLATFORM_EMAIL, PLATFORM_NAME } from "./repo-ops";
import {
  affectedRows,
  executingAttempts,
  getAttemptByOp,
  getUserName,
  getVersion,
  isDupKey,
  otherSeriesFinals,
  seriesFinalOid,
  type Q,
} from "./store";

/**
 * 申请冻结（T6b）、定稿事务（T6c）与恢复。全部在项目互斥锁内执行；
 * collab_versions.state 的每次写入都是 `WHERE state=? AND rev=?` 条件更新并 rev+1（T4.4 状态写入通则）。
 */

// ---------------- 入参校验 ----------------

const DESC_KINDS = new Set(["新增", "调整", "修复"]);

export function parseDescription(v: unknown): DescriptionItem[] {
  if (!Array.isArray(v) || v.length > 200) throw new GatewayFail("validation_error", "description 必须是不超过 200 条的列表");
  return v.map((it) => {
    const o = it as { kind?: unknown; text?: unknown } | null;
    if (!o || typeof o !== "object" || typeof o.text !== "string" || !o.text.trim() || o.text.length > 4000) {
      throw new GatewayFail("validation_error", "description 每一项都需要非空 text");
    }
    if (o.kind !== undefined && (typeof o.kind !== "string" || !DESC_KINDS.has(o.kind))) {
      throw new GatewayFail("validation_error", "description.kind 只能是 新增 / 调整 / 修复");
    }
    return o.kind ? { kind: o.kind as DescriptionItem["kind"], text: o.text.trim() } : { text: o.text.trim() };
  });
}

function requireActor(v: unknown): string {
  if (typeof v !== "string" || !isUuid(v)) throw new GatewayFail("validation_error", "actorId 不合法");
  return v;
}

function requireRev(v: unknown): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new GatewayFail("validation_error", "expectedRev 不合法");
  return v;
}

function versionRef(versionId: string): string {
  try {
    return versionBranchRef(versionId);
  } catch {
    throw new GatewayFail("not_found", "版本不存在");
  }
}

/** 状态不符时的错误码（P2）。 */
function stateError(state: CollabVersion["state"], expected: CollabVersion["state"]): GatewayFail {
  if (state === "finalizing") return new GatewayFail("version_finalizing", MSG.finalizing, { state });
  if (expected === "draft") {
    if (state === "pending") return new GatewayFail("version_pending", MSG.pending, { state });
    return new GatewayFail("version_not_draft", MSG.notDraft, { state });
  }
  return new GatewayFail("state_changed", MSG.stateChanged, { state });
}

// ---------------- 目标线（D7） ----------------

async function targetFor(ctx: Ctx, q: Q, dir: string, ver: CollabVersion): Promise<{ target: TargetLine; seriesFinal: string | null }> {
  const mainOid = await ctx.git.revParse(dir, MAIN_REF);
  if (!mainOid) throw new GatewayFail("internal_error", "仓库缺少 main");
  if (ver.kind === "primary") {
    return { target: computeTargetLine({ kind: "primary", seriesId: ver.seriesId, mainOid, seriesFinalOid: null, maintOid: null }), seriesFinal: null };
  }
  const seriesFinal = await seriesFinalOid(q, ver.projectId, ver.seriesId);
  if (!seriesFinal) throw new GatewayFail("validation_error", "修订所属系列还没有定稿");
  const maintOid = await ctx.git.revParse(dir, maintRef(ver.seriesId));
  return { target: computeTargetLine({ kind: "revision", seriesId: ver.seriesId, mainOid, seriesFinalOid: seriesFinal, maintOid }), seriesFinal };
}

/** 维护线防混入（D7）：冻结提交含有不属于本系列、且不是 series_final 祖先的定稿提交 → 混入。 */
async function maintContaminated(ctx: Ctx, q: Q, dir: string, ver: CollabVersion, seriesFinal: string, head: string): Promise<boolean> {
  for (const f of await otherSeriesFinals(q, ver.projectId, ver.seriesId)) {
    if ((await ctx.git.isAncestor(dir, f, head)) && !(await ctx.git.isAncestor(dir, f, seriesFinal))) return true;
  }
  return false;
}

async function requireWritableRepo(q: Q, projectId: string, lock: boolean) {
  const base = q
    .select({ status: collabRepos.status, ownerId: projects.ownerId, archivedAt: projects.archivedAt, kind: projects.kind })
    .from(collabRepos)
    .innerJoin(projects, eq(projects.id, collabRepos.projectId))
    .where(eq(collabRepos.projectId, projectId))
    .limit(1);
  const [row] = lock ? await base.for("update") : await base;
  if (!row || row.kind !== "collab") throw new GatewayFail("not_found", "项目不存在");
  if (row.status !== "ready" || row.archivedAt) throw new GatewayFail("repo_not_ready", MSG.repoNotReady);
  return row;
}

// ---------------- 申请冻结（T6b，作者非创建者） ----------------

export async function submitVersion(
  ctx: Ctx,
  projectId: string,
  versionId: string,
  body: { actorId?: unknown; expectedRev?: unknown; description?: unknown },
): Promise<SubmitResponse> {
  const actorId = requireActor(body.actorId);
  const expectedRev = requireRev(body.expectedRev);
  const description = parseDescription(body.description);
  const ref = versionRef(versionId);
  const dir = repoDir(ctx, projectId);

  return inProjectLock(ctx, projectId, async () => {
    const repo = await requireWritableRepo(db, projectId, false);
    const ver = await getVersion(db, versionId);
    if (!ver || ver.projectId !== projectId) throw new GatewayFail("not_found", "版本不存在");
    if (ver.authorId !== actorId) throw new GatewayFail("forbidden_role", "只有版本作者能申请定稿");
    if (repo.ownerId === actorId) throw new GatewayFail("validation_error", "创建者自己的版本申请即定稿，请调用 finalize（selfSubmit=true）");
    const membership = await getCollabMembership(projectId, actorId);
    if (membership.status !== "member") throw new GatewayFail("forbidden_role", "不是本项目有效成员");
    if (ver.state !== "draft") throw stateError(ver.state, "draft");
    if (ver.rev !== expectedRev) throw new GatewayFail("state_changed", MSG.stateChanged, { rev: ver.rev });

    // 1. 读版本分支头（锁内没有推送在途，冻结值必定等于之后的分支头）
    const head = await ctx.git.revParse(dir, ref);
    if (!head) throw new GatewayFail("internal_error", "版本分支不存在");
    // 2. 目标线当前内容必须是分支头的祖先
    const { target, seriesFinal } = await targetFor(ctx, db, dir, ver);
    if (!(await ctx.git.isAncestor(dir, target.baseOid, head))) {
      throw new GatewayFail("behind_target", MSG.behindTarget, { targetRef: target.ref, targetOid: target.baseOid });
    }
    if (target.ref !== MAIN_REF && seriesFinal && (await maintContaminated(ctx, db, dir, ver, seriesFinal, head))) {
      throw new GatewayFail("maint_contaminated", MSG.maintContaminated);
    }
    // 3. 条件更新
    const res = await db
      .update(collabVersions)
      .set({ state: "pending", submittedOid: head, description, lastReason: null, rev: sql`${collabVersions.rev} + 1`, updatedAt: new Date() })
      .where(and(eq(collabVersions.id, versionId), eq(collabVersions.state, "draft"), eq(collabVersions.rev, expectedRev)));
    if (affectedRows(res) !== 1) throw new GatewayFail("state_changed", MSG.stateChanged);
    const indexReport = await indexReportAt(ctx, dir, head);
    return { versionId, state: "pending", submittedOid: head, rev: expectedRev + 1, indexReport };
  });
}

// ---------------- 定稿事务（T6c） ----------------

type Plan = {
  attemptId: string;
  projectId: string;
  versionId: string;
  /** 第 1 步之后版本的 rev（finalizing） */
  rev: number;
  targetRef: string;
  createsMaint: boolean;
  expectedOldOid: string | null;
  newOid: string;
  tagName: string;
  taggerTime: number;
  tagMessage: string;
  seriesFinal: string | null;
  seriesId: string;
};

function describeLines(items: DescriptionItem[]): string[] {
  return items.length ? items.map((d) => `- ${d.kind ? `${d.kind}：` : ""}${d.text}`) : ["- （无）"];
}

/** 标签说明全文在第 1 步固定并写入 attempt，恢复时按记录重算出同一标签对象。 */
function buildTagMessage(i: {
  ver: CollabVersion;
  description: DescriptionItem[];
  authorName: string;
  reviewerName: string;
  selfSubmit: boolean;
  targetRef: string;
}): string {
  const lines = [
    `${i.ver.number} ${i.ver.name}`,
    "",
    `目标：${i.ver.goal?.trim() || "（未填写）"}`,
    "",
    "版本描述：",
    ...describeLines(i.description),
    "",
    `作者：${i.authorName}`,
    i.selfSubmit ? `审核：${i.reviewerName}（项目创建者自己的版本，免审）` : `审核：${i.reviewerName}`,
    "",
    `Prd-Lab-Project: ${i.ver.projectId}`,
    `Prd-Lab-Version: ${i.ver.id}`,
    `Prd-Lab-Series: ${i.ver.seriesId}`,
    `Prd-Lab-Author: ${i.ver.authorId}`,
    `Prd-Lab-Target: ${i.targetRef}`,
  ];
  return lines.join("\n") + "\n";
}

export function tagObjectContent(p: { newOid: string; tagName: string; taggerTime: number; tagMessage: string }): string {
  return `object ${p.newOid}\ntype commit\ntag ${p.tagName}\ntagger ${PLATFORM_NAME} <${PLATFORM_EMAIL}> ${p.taggerTime} +0000\n\n${p.tagMessage}`;
}

async function writeTagObject(ctx: Ctx, dir: string, p: Plan | CollabFinalAttempt): Promise<string> {
  return ctx.git.ok(dir, ["mktag"], {
    input: tagObjectContent({ newOid: p.newOid, tagName: p.tagName, taggerTime: Number(p.taggerTime), tagMessage: p.tagMessage }),
  });
}

/** 第 2、4 步失败：同一 SQL 事务把 attempt 记为 failed，版本 finalizing → draft、rev+1。 */
async function failAttempt(plan: Plan, code: GatewayErrorCode, message: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(collabFinalAttempts)
      .set({ state: "failed", failReason: formatFailReason(code, message), finishedAt: new Date() })
      .where(and(eq(collabFinalAttempts.id, plan.attemptId), eq(collabFinalAttempts.state, "executing")));
    const res = await tx
      .update(collabVersions)
      .set({ state: "draft", lastReason: message, rev: sql`${collabVersions.rev} + 1`, updatedAt: new Date() })
      .where(and(eq(collabVersions.id, plan.versionId), eq(collabVersions.state, "finalizing"), eq(collabVersions.rev, plan.rev)));
    if (affectedRows(res) !== 1) throw new Error("version state changed while finalizing");
  });
}

/** 第 5 步：attempt → done；版本 final；repos.state_rev+1。任何一处条件不满足则整体回滚并抛错。 */
async function completeAttempt(plan: Plan): Promise<void> {
  await db.transaction(async (tx) => {
    const a = await tx
      .update(collabFinalAttempts)
      .set({ state: "done", finishedAt: new Date() })
      .where(and(eq(collabFinalAttempts.id, plan.attemptId), eq(collabFinalAttempts.state, "executing")));
    if (affectedRows(a) !== 1) throw new Error("attempt is no longer executing");
    const v = await tx
      .update(collabVersions)
      .set({ state: "final", lastReason: null, rev: sql`${collabVersions.rev} + 1`, updatedAt: new Date() })
      .where(and(eq(collabVersions.id, plan.versionId), eq(collabVersions.state, "finalizing"), eq(collabVersions.rev, plan.rev)));
    if (affectedRows(v) !== 1) throw new Error("version is no longer finalizing");
    await tx
      .update(collabRepos)
      .set({ stateRev: sql`${collabRepos.stateRev} + 1` })
      .where(eq(collabRepos.projectId, plan.projectId));
  });
}

function txLines(plan: Plan, tagOid: string | null, includeTarget: boolean): string {
  const lines = ["start", `verify ${versionBranchRef(plan.versionId)} ${plan.newOid}`];
  if (includeTarget) {
    lines.push(plan.createsMaint ? `create ${plan.targetRef} ${plan.newOid}` : `update ${plan.targetRef} ${plan.newOid} ${plan.expectedOldOid}`);
  }
  if (tagOid) lines.push(`create refs/tags/${plan.tagName} ${tagOid}`);
  return lines.join("\n") + "\nprepare\n";
}

/**
 * 第 4 步：update-ref --stdin 事务（先目标线、后标签）。逐步驱动 start → prepare → commit，
 * 以便在 prepare 与 commit 之间注入故障（AC-10）。失败抛 GitTxError（Git 无变化）。
 */
class GitTxError extends Error {}

function runRefTransaction(ctx: Ctx, dir: string, script: string, crashAfterPrepare: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["--git-dir", dir, "update-ref", "--stdin"], { env: ctx.git.env(), stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let committed = false;
    child.stdout.on("data", (c: Buffer) => {
      out += c.toString("utf8");
      if (!committed && out.includes("prepare: ok")) {
        committed = true;
        if (crashAfterPrepare) {
          fault(ctx, "after-prepare", () => child.kill("SIGKILL"));
        }
        child.stdin.end("commit\n");
      }
    });
    child.stderr.on("data", (c: Buffer) => (err += c.toString("utf8")));
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 && out.includes("commit: ok")) resolve();
      else reject(new GitTxError(err.trim() || `update-ref exited ${code}`));
    });
    child.stdin.write(script);
    // 若 prepare 失败，git 会直接退出；无需再写 commit
  });
}

function finalizedResult(plan: Pick<Plan, "attemptId" | "versionId" | "newOid" | "targetRef" | "tagName">, tagOid: string): FinalizeResponse {
  return { state: "done", attemptId: plan.attemptId, versionId: plan.versionId, newOid: plan.newOid, targetRef: plan.targetRef, tagName: plan.tagName, tagOid };
}

export async function finalizeVersion(
  ctx: Ctx,
  projectId: string,
  versionId: string,
  body: { opId?: unknown; actorId?: unknown; expectedRev?: unknown; selfSubmit?: unknown; description?: unknown },
): Promise<FinalizeResponse> {
  if (typeof body.opId !== "string" || !/^[A-Za-z0-9_.:-]{1,64}$/.test(body.opId)) throw new GatewayFail("validation_error", "opId 不合法");
  const opId = body.opId;
  const actorId = requireActor(body.actorId);
  const expectedRev = requireRev(body.expectedRev);
  if (typeof body.selfSubmit !== "boolean") throw new GatewayFail("validation_error", "selfSubmit 必须是布尔值");
  const selfSubmit = body.selfSubmit;
  const selfDescription = selfSubmit ? parseDescription(body.description ?? []) : null;
  const ref = versionRef(versionId);
  const dir = repoDir(ctx, projectId);

  return inProjectLock(ctx, projectId, async () => {
    // 同 opId 重放
    const prior = await getAttemptByOp(opId);
    if (prior) return replayAttempt(ctx, dir, prior, { projectId, versionId, actorId });

    // ---- 第 1 步：SQL 事务（锁 collab_repos 行 → 锁 collab_versions 行）----
    let plan: Plan;
    try {
      plan = await db.transaction(async (tx) => {
        const repo = await requireWritableRepo(tx, projectId, true);
        const ver = await getVersion(tx, versionId, true);
        if (!ver || ver.projectId !== projectId) throw new GatewayFail("not_found", "版本不存在");
        if (repo.ownerId !== actorId) throw new GatewayFail("forbidden_role", "只有项目创建者能审核");
        if (selfSubmit && ver.authorId !== actorId) throw new GatewayFail("validation_error", "selfSubmit 只用于创建者自己的版本");
        if (!selfSubmit && ver.authorId === actorId) throw new GatewayFail("validation_error", "创建者自己的版本请用 selfSubmit");
        const expectedState = selfSubmit ? "draft" : "pending";
        if (ver.state !== expectedState) throw stateError(ver.state, expectedState);
        if (ver.rev !== expectedRev) throw new GatewayFail("state_changed", MSG.stateChanged, { rev: ver.rev });

        const newOid = selfSubmit ? await ctx.git.revParse(dir, ref) : ver.submittedOid;
        if (!newOid) throw new GatewayFail("internal_error", "找不到要定稿的提交");
        const { target, seriesFinal } = await targetFor(ctx, tx, dir, ver);
        const description = selfDescription ?? ((ver.description as DescriptionItem[] | null) ?? []);
        const tagName = releaseTagName(ver.number);
        const tagMessage = buildTagMessage({
          ver,
          description,
          authorName: await getUserName(tx, ver.authorId),
          reviewerName: await getUserName(tx, actorId),
          selfSubmit,
          targetRef: target.ref,
        });
        const taggerTime = Math.floor(Date.now() / 1000);
        const attemptId = randomUUID();
        await tx.insert(collabFinalAttempts).values({
          id: attemptId,
          opId,
          projectId,
          versionId,
          targetRef: target.ref,
          targetCreated: target.createsMaint ? 1 : 0,
          expectedOldOid: target.currentOid,
          newOid,
          tagName,
          taggerTime,
          tagMessage,
          reviewerId: actorId,
          state: "executing",
        });
        const upd = await tx
          .update(collabVersions)
          .set({
            state: "finalizing",
            rev: sql`${collabVersions.rev} + 1`,
            updatedAt: new Date(),
            ...(selfSubmit ? { submittedOid: newOid, description } : {}),
          })
          .where(and(eq(collabVersions.id, versionId), eq(collabVersions.state, expectedState), eq(collabVersions.rev, expectedRev)));
        if (affectedRows(upd) !== 1) throw new GatewayFail("state_changed", MSG.stateChanged);
        return {
          attemptId,
          projectId,
          versionId,
          rev: expectedRev + 1,
          targetRef: target.ref,
          createsMaint: target.createsMaint,
          expectedOldOid: target.currentOid,
          newOid,
          tagName,
          taggerTime,
          tagMessage,
          seriesFinal,
          seriesId: ver.seriesId,
        };
      });
    } catch (e) {
      if (isDupKey(e)) {
        const again = await getAttemptByOp(opId);
        if (again) return replayAttempt(ctx, dir, again, { projectId, versionId, actorId });
      }
      throw e;
    }
    fault(ctx, "after-attempt");

    // ---- 第 2 步：检查（不改 Git）----
    const failWith = async (code: GatewayErrorCode, message: string): Promise<FinalizeResponse> => {
      await failAttempt(plan, code, message);
      return { state: "failed", attemptId: plan.attemptId, versionId, failCode: code, failReason: message };
    };
    const base = plan.createsMaint ? plan.seriesFinal! : plan.expectedOldOid!;
    if (!(await ctx.git.isAncestor(dir, base, plan.newOid))) return failWith("behind_target", MSG.behindTarget);
    if (plan.targetRef !== MAIN_REF) {
      const ver = (await getVersion(db, versionId))!;
      if (await maintContaminated(ctx, db, dir, ver, plan.seriesFinal!, plan.newOid)) return failWith("maint_contaminated", MSG.maintContaminated);
    }
    const report = await indexReportAt(ctx, dir, plan.newOid);
    if (!report.ok) {
      const paths = report.problems.map((p) => p.message).join("；");
      return failWith("index_invalid", `AGENTS.md 项目索引不合格，请补一次提交后再申请：${paths}`);
    }

    // ---- 第 3 步：写标签对象 ----
    const tagOid = await writeTagObject(ctx, dir, plan);
    fault(ctx, "after-mktag");

    // ---- 第 4 步：引用事务 ----
    const untrack = ctx.locks.trackWriter(projectId);
    try {
      await runRefTransaction(ctx, dir, txLines(plan, tagOid, true), ctx.hooks.crashAt === "after-prepare");
    } catch (e) {
      if (!(e instanceof GitTxError)) throw e;
      const msg = e.message;
      console.warn(`[git-gateway] finalize ref transaction failed for attempt ${plan.attemptId}: ${msg}`);
      // 按 Git 实际状态归类（stderr 里的引用名可能只是加锁失败，不代表目标线已变）
      const targetNow = await ctx.git.revParse(dir, plan.targetRef);
      if (targetNow !== plan.expectedOldOid) return failWith("behind_target", MSG.behindTarget);
      if ((await ctx.git.revParse(dir, versionBranchRef(versionId))) !== plan.newOid) {
        return failWith("state_changed", "版本分支已变化，请重新申请");
      }
      return failWith("internal_error", `定稿写入失败，请稍后重试：${msg}`);
    } finally {
      untrack();
    }
    fault(ctx, "after-commit");

    // ---- 第 5 步：SQL 事务 ----
    try {
      if (ctx.hooks.failStep5) throw new Error("test fault: step 5");
      await completeAttempt(plan);
    } catch (e) {
      console.error(`[git-gateway] finalize step 5 failed for attempt ${plan.attemptId}; left for recovery:`, e);
      return { state: "executing", attemptId: plan.attemptId, versionId };
    }
    return finalizedResult(plan, tagOid);
  });
}

async function replayAttempt(
  ctx: Ctx,
  dir: string,
  a: CollabFinalAttempt,
  expect: { projectId: string; versionId: string; actorId: string },
): Promise<FinalizeResponse> {
  if (a.projectId !== expect.projectId || a.versionId !== expect.versionId || a.reviewerId !== expect.actorId) {
    throw new GatewayFail("idempotency_conflict", "opId 已用于其他项目、版本或操作人");
  }
  if (a.state === "executing") return { state: "executing", attemptId: a.id, versionId: a.versionId };
  if (a.state === "failed") {
    const { code, message } = parseFailReason(a.failReason);
    return { state: "failed", attemptId: a.id, versionId: a.versionId, failCode: code, failReason: message };
  }
  const tagOid = (await ctx.git.revParse(dir, `refs/tags/${a.tagName}`)) ?? "";
  return finalizedResult({ attemptId: a.id, versionId: a.versionId, newOid: a.newOid, targetRef: a.targetRef, tagName: a.tagName }, tagOid);
}

// ---------------- 恢复（T6c） ----------------

async function freezeProject(projectId: string, why: string): Promise<void> {
  await db.update(collabRepos).set({ status: "failed" }).where(eq(collabRepos.projectId, projectId));
  console.error(`[git-gateway] ALERT project ${projectId} frozen (status=failed), manual intervention required: ${why}`);
}

/**
 * 对一个项目执行恢复（调用方持项目锁）：
 *   1. 本进程没有该项目的在途写引用子进程时，删除 refs/ 下遗留的 *.lock；
 *   2. 对每条 executing 按「目标线当前值 × 标签当前值」处理（T 为按记录重算的标签对象 oid）：
 *      | 目标线             | 标签   | 处理                                   |
 *      | = new_oid          | = T    | 已生效，补做第 5 步                     |
 *      | = new_oid          | 不存在 | 补建标签（CAS 新建）后补做第 5 步        |
 *      | = expected_old_oid | 不存在 | 未生效，按失败处理                       |
 *      | = expected_old_oid | = T    | 补推进目标线（CAS）后补做第 5 步         |
 *      | 其他               | 其他   | 项目标 failed、停止写入并告警            |
 *      （new_oid 与 expected_old_oid 相同且标签不存在时按「未生效」处理，两者都与 Git 一致。）
 *   3. 补做第 5 步遇到数据库约束冲突或条件不满足时，不重试，转入最后一行处理。
 */
async function recoverLocked(ctx: Ctx, projectId: string): Promise<RecoverResponse> {
  const res: RecoverResponse = { checked: 0, completed: 0, failed: 0, frozen: 0 };
  await cleanupStaleLocks(ctx, projectId);
  const dir = repoDir(ctx, projectId);
  for (const a of await executingAttempts(projectId)) {
    res.checked++;
    const ver = await getVersion(db, a.versionId);
    const plan: Plan = {
      attemptId: a.id,
      projectId,
      versionId: a.versionId,
      rev: ver?.rev ?? -1,
      targetRef: a.targetRef,
      createsMaint: a.targetCreated === 1,
      expectedOldOid: a.expectedOldOid,
      newOid: a.newOid,
      tagName: a.tagName,
      taggerTime: Number(a.taggerTime),
      tagMessage: a.tagMessage,
      seriesFinal: null,
      seriesId: ver?.seriesId ?? "",
    };
    const freeze = async (why: string) => {
      res.frozen++;
      await freezeProject(projectId, `attempt ${a.id}: ${why}`);
    };
    if (!ver || ver.state !== "finalizing") {
      await freeze(`version state is ${ver?.state ?? "missing"}, expected finalizing`);
      continue;
    }
    const T = await writeTagObject(ctx, dir, plan);
    const target = await ctx.git.revParse(dir, a.targetRef);
    const tag = await ctx.git.revParse(dir, `refs/tags/${a.tagName}`);
    const atOld = a.expectedOldOid === null ? target === null : target === a.expectedOldOid;
    const atNew = target === a.newOid;

    const finish = async () => {
      try {
        await completeAttempt(plan);
        res.completed++;
      } catch (e) {
        await freeze(`step 5 could not be completed: ${isDupKey(e) ? "unique constraint conflict" : String(e)}`);
      }
    };

    try {
      if (tag === T && atNew) {
        await finish();
      } else if (tag === T && atOld) {
        await runRefTransactionTracked(ctx, projectId, dir, txLines(plan, null, true));
        await finish();
      } else if (tag === null && atOld) {
        await failAttempt(plan, "internal_error", MSG.interrupted);
        res.failed++;
      } else if (tag === null && atNew) {
        await platformWrite(ctx, projectId, dir, ["update-ref", `refs/tags/${a.tagName}`, T, ZERO_OID]);
        await finish();
      } else {
        await freeze(`target=${target ?? "absent"} tag=${tag ?? "absent"} expected new=${a.newOid} old=${a.expectedOldOid ?? "absent"} T=${T}`);
      }
    } catch (e) {
      await freeze(`recovery git step failed: ${String(e)}`);
    }
  }
  return res;
}

async function runRefTransactionTracked(ctx: Ctx, projectId: string, dir: string, script: string): Promise<void> {
  const untrack = ctx.locks.trackWriter(projectId);
  try {
    await runRefTransaction(ctx, dir, script, false);
  } finally {
    untrack();
  }
}

export async function recoverProject(ctx: Ctx, projectId: string): Promise<RecoverResponse> {
  repoDir(ctx, projectId);
  return inProjectLock(ctx, projectId, () => recoverLocked(ctx, projectId));
}

/** 启动时：清理所有仓库的残留锁（此时没有任何在途子进程），再恢复全部 executing。定期：只恢复有 executing 的项目。 */
export async function recoverAll(ctx: Ctx, opts: { projectIds?: string[] } = {}): Promise<RecoverResponse> {
  const total: RecoverResponse = { checked: 0, completed: 0, failed: 0, frozen: 0 };
  const ids = new Set<string>(opts.projectIds ?? []);
  for (const a of await executingAttempts()) ids.add(a.projectId);
  for (const pid of ids) {
    try {
      const r = await recoverProject(ctx, pid);
      total.checked += r.checked;
      total.completed += r.completed;
      total.failed += r.failed;
      total.frozen += r.frozen;
    } catch (e) {
      console.error(`[git-gateway] recovery of project ${pid} failed:`, e);
    }
  }
  return total;
}
