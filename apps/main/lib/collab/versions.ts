import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  ACTION_FROM_STATES,
  COLLAB_CONTRACT_VERSION,
  COLLAB_FIELD_LIMITS,
  collabFinalAttempts,
  collabVersions,
  db,
  idempotencyKeys,
  normalizeVersionNumber,
  STATE_LABEL,
  suggestRevisionNumber,
  type ActionResponse,
  type CollabVersionAction,
  type CollabVersionState,
  type FinalAttemptView,
  type FinalizeResponse,
  type IndexCheckApiResponse,
  type IndexReport,
  type VersionDetailResponse,
} from "@prd-lab/core";
import type { Session } from "@/lib/api/auth-guard";
import { isPgError, PG_UNIQUE_VIOLATION } from "@/lib/api/pg-errors";
import { gateway, GatewayRpcError } from "./gateway-client";
import {
  buildCard,
  CollabError,
  commitRange,
  descriptionOf,
  groupCards,
  listVersionRows,
  loadGitContext,
  loadReadableProject,
  loadReadableVersion,
  loadVersionRow,
  parseDescription,
  parseGoal,
  parseName,
  parseOpId,
  parseRev,
  readJsonBody,
  requireMember,
  requireReady,
  targetLineOf,
  visibleOid,
  type ProjectAccess,
  type VersionRow,
} from "./service";

const CV = COLLAB_CONTRACT_VERSION;

// ---------------------------------------------------------------------------------------------
// 读

export async function listVersions(session: Session, pid: string, url: URL): Promise<Response> {
  const access = await loadReadableProject(pid, session.userId);
  const includeAbandoned = url.searchParams.get("includeAbandoned") === "1" || url.searchParams.get("includeAbandoned") === "true";
  const rows = (await listVersionRows(pid)).filter((v) => includeAbandoned || v.state !== "abandoned");
  if (rows.length === 0 || access.project.repoStatus !== "ready") {
    return Response.json({ contractVersion: CV, versions: [], includeAbandoned });
  }
  const ctx = await loadGitContext(pid);
  const cards = await Promise.all(rows.map((v) => buildCard(pid, v, ctx)));
  return Response.json({ contractVersion: CV, versions: groupCards(cards), includeAbandoned });
}

function attemptView(a: typeof collabFinalAttempts.$inferSelect | undefined): FinalAttemptView | null {
  if (!a) return null;
  return {
    attemptId: a.id,
    opId: a.opId,
    state: a.state,
    failReason: a.failReason,
    createdAt: new Date(a.createdAt).toISOString(),
    finishedAt: a.finishedAt ? new Date(a.finishedAt).toISOString() : null,
  };
}

async function detailOf(access: ProjectAccess, version: VersionRow): Promise<VersionDetailResponse> {
  requireReady(access);
  const pid = access.project.id;
  const [ctx, lastAttempts] = await Promise.all([
    loadGitContext(pid),
    db
      .select()
      .from(collabFinalAttempts)
      .where(eq(collabFinalAttempts.versionId, version.id))
      .orderBy(desc(collabFinalAttempts.createdAt))
      .limit(1),
  ]);
  const card = await buildCard(pid, version, ctx);
  let indexReport: IndexReport | null = null;
  if (version.state === "pending") indexReport = await gateway.indexCheck(pid, card.headOid);
  return {
    contractVersion: CV,
    version: card,
    targetRef: targetLineOf(version, ctx).ref,
    lastAttempt: attemptView(lastAttempts[0]),
    indexReport,
  };
}

export async function versionDetail(session: Session, vid: string): Promise<Response> {
  const { access, version } = await loadReadableVersion(vid, session.userId);
  return Response.json(await detailOf(access, version));
}

/** GET /versions/:vid/index-check：按当前可见提交检查项目索引，供申请前预检（创建者自己的版本申请即定稿，不合格直接失败）。 */
export async function versionIndexCheck(session: Session, vid: string): Promise<Response> {
  const { access, version } = await loadReadableVersion(vid, session.userId);
  requireReady(access);
  const commitOid = visibleOid(version, await loadGitContext(access.project.id));
  const body: IndexCheckApiResponse = { contractVersion: CV, commitOid, indexReport: await gateway.indexCheck(access.project.id, commitOid) };
  return Response.json(body);
}

// ---------------------------------------------------------------------------------------------
// 新建版本或修订（设计 P3-2 / D7）

export async function createVersion(session: Session, pid: string, request: Request): Promise<Response> {
  const access = await loadReadableProject(pid, session.userId);
  requireMember(access);
  requireReady(access);
  const body = await readJsonBody(request);

  const name = parseName(body.name);
  if (!name) throw new CollabError("validation_error", "name required (1..255)");
  const goal = parseGoal(body.goal);
  if (goal === null) throw new CollabError("validation_error", "goal must be string (≤5000)");
  const description = parseDescription(body.description);
  if (!description) throw new CollabError("validation_error", "description must be [{ kind?: 新增|调整|修复, text }]");
  if (body.sourceFinalId !== undefined && typeof body.sourceFinalId !== "string") {
    throw new CollabError("validation_error", "sourceFinalId must be string");
  }

  const versionId = randomUUID();
  let seriesId: string = versionId;
  let kind: "primary" | "revision" = "primary";
  let baseOid: string;
  let sourceFinalId: string | null = null;
  let rawNumber = body.number;

  if (typeof body.sourceFinalId === "string") {
    // 修订：起点固定为系列当前定稿
    const source = await loadVersionRow(body.sourceFinalId);
    if (!source || source.projectId !== pid || source.state !== "final") {
      throw new CollabError("validation_error", "sourceFinalId 必须是本项目的定稿版本");
    }
    const ctx = await loadGitContext(pid);
    const seriesFinal = ctx.seriesFinal.get(source.seriesId);
    if (!seriesFinal || seriesFinal.versionId !== source.id) {
      throw new CollabError("validation_error", "修订只能基于该系列当前定稿", {
        currentFinalId: seriesFinal?.versionId ?? null,
      });
    }
    seriesId = source.seriesId;
    kind = "revision";
    baseOid = seriesFinal.newOid;
    sourceFinalId = source.id;
    if (rawNumber === undefined || rawNumber === null || rawNumber === "") {
      const rows = await listVersionRows(pid);
      const taken = new Set(rows.map((v) => v.numberKey));
      // 默认编号以系列主版本编号为基础（在 V1.0.1 上再修订 → V1.0.2），与网页一致（验收 P-11）
      const primary = rows.find((v) => v.id === source.seriesId);
      rawNumber = suggestRevisionNumber(primary?.number ?? source.number, taken);
    }
  } else {
    // 主版本：从当前正式内容起步（还没有定稿时就是初始提交）
    baseOid = (await gateway.refs(pid)).main;
  }

  if (typeof rawNumber !== "string") throw new CollabError("validation_error", "number required");
  const num = normalizeVersionNumber(rawNumber);
  if (!num.ok) throw new CollabError("validation_error", num.reason, { field: "number" });

  try {
    await db.insert(collabVersions).values({
      id: versionId,
      projectId: pid,
      seriesId,
      kind,
      sourceFinalId,
      authorId: session.userId,
      name,
      number: num.number,
      numberKey: num.numberKey,
      goal: goal ?? null,
      description,
      state: "draft",
      baseOid,
    });
  } catch (e) {
    if (isPgError(e, PG_UNIQUE_VIOLATION)) {
      throw new CollabError("number_conflict", `编号 ${num.number} 已被本项目的其他版本使用（含已放弃，大小写不敏感）`);
    }
    throw e;
  }

  // 平台在 Git 创建版本分支；失败则撤掉版本行（编号随之释放）
  try {
    await gateway.createBranch(pid, versionId, { baseOid });
  } catch (e) {
    await db.delete(collabVersions).where(and(eq(collabVersions.id, versionId), eq(collabVersions.state, "draft")));
    throw e;
  }

  const created = (await loadVersionRow(versionId))!;
  const detail = await detailOf(access, created);
  return Response.json(detail, { status: 201 });
}

// ---------------------------------------------------------------------------------------------
// 状态动作

/** 动作在当前状态不允许时的错误码（设计 P2）。 */
export function stateError(action: CollabVersionAction, state: CollabVersionState): CollabError {
  if (state === "finalizing") return new CollabError("version_finalizing", "版本正在定稿处理中，请稍后再看");
  const needs = ACTION_FROM_STATES[action];
  if (needs.includes("draft") && !needs.includes("pending")) {
    if (state === "pending") return new CollabError("version_pending", "已申请定稿，撤回后再改");
    return new CollabError("version_not_draft", "只有草稿版本可以执行此操作", { state });
  }
  // 需要待审核等其他状态的动作：如实说明当前状态与所需状态，不要误导成「并发变化」（验收 P-9）
  const required = [...new Set(needs.map((n) => STATE_LABEL[n]))].join("、");
  return new CollabError(
    "state_changed",
    `当前版本是「${STATE_LABEL[state]}」，不能${ACTION_LABEL[action]}（需要「${required}」状态）`,
    { state, required: needs },
  );
}

const ACTION_LABEL: Record<CollabVersionAction, string> = {
  edit: "编辑",
  submit: "申请定稿",
  withdraw: "撤回",
  approve: "通过",
  return: "退回",
  abandon: "放弃",
  resume: "恢复",
};

function requireState(action: CollabVersionAction, v: VersionRow): void {
  if (!ACTION_FROM_STATES[action].includes(v.state)) throw stateError(action, v.state);
}

function requireAuthor(session: Session, v: VersionRow): void {
  if (v.authorId !== session.userId) throw new CollabError("forbidden_role", "只有版本作者可以执行此操作");
}

/** 改版本信息：作者本人；项目创建者与管理员可改所有人的版本。 */
function requireEditor(session: Session, access: ProjectAccess, v: VersionRow): void {
  if (v.authorId === session.userId || access.project.ownerId === session.userId) return;
  const m = access.membership;
  if (m.status === "member" && (m.role === "lead" || m.role === "admin")) return;
  throw new CollabError("forbidden_role", "只能编辑自己的版本；项目创建者和管理员可以编辑所有版本");
}

function requireReviewer(session: Session, access: ProjectAccess): void {
  if (access.project.ownerId !== session.userId) throw new CollabError("forbidden_role", "只有项目创建者可以审核");
}

function requireRevMatch(v: VersionRow, expectedRev: number | null): void {
  if (expectedRev !== null && expectedRev !== v.rev) {
    throw new CollabError("state_changed", "版本已被修改，请刷新后重试", { rev: v.rev, state: v.state });
  }
}

/** 状态写入通则：WHERE state=? AND rev=?，rev+1；条件不满足时按当前状态给出错误。 */
async function conditionalUpdate(
  v: VersionRow,
  action: CollabVersionAction,
  set: Partial<typeof collabVersions.$inferInsert>,
): Promise<void> {
  const [res] = await db
    .update(collabVersions)
    .set({ ...set, rev: sql`${collabVersions.rev} + 1`, updatedAt: new Date() })
    .where(and(eq(collabVersions.id, v.id), eq(collabVersions.state, v.state), eq(collabVersions.rev, v.rev)));
  if ((res as { affectedRows?: number }).affectedRows === 1) return;
  const now = await loadVersionRow(v.id);
  if (!now) throw new CollabError("not_found");
  if (!ACTION_FROM_STATES[action].includes(now.state)) throw stateError(action, now.state);
  throw new CollabError("state_changed", "版本已被修改，请刷新后重试", { rev: now.rev, state: now.state });
}

async function actionResult(
  access: ProjectAccess,
  vid: string,
  result: ActionResponse["result"],
  extra: Partial<ActionResponse> = {},
): Promise<Response> {
  const version = (await loadVersionRow(vid))!;
  const detail = await detailOf(access, version);
  const body: ActionResponse = { contractVersion: CV, result, version: detail.version, ...extra };
  return Response.json(body);
}

async function loadForWrite(session: Session, vid: string) {
  const { access, version } = await loadReadableVersion(vid, session.userId);
  requireMember(access);
  requireReady(access);
  return { access, version };
}

/**
 * PATCH /versions/:vid：改名称、目标、描述（仅草稿；编号不可改）。
 * 谁能改：作者改自己的；项目创建者（lead）与管理员（admin）可改任何人的（用户 2026-11-30 拍板）。
 */
export async function patchVersion(session: Session, vid: string, request: Request): Promise<Response> {
  const { access, version } = await loadForWrite(session, vid);
  const body = await readJsonBody(request);
  if (body.number !== undefined) throw new CollabError("validation_error", "编号不可修改", { field: "number" });
  const expectedRev = parseRev(body.expectedRev);
  if (expectedRev === null) throw new CollabError("validation_error", "expectedRev required");
  const set: Partial<typeof collabVersions.$inferInsert> = {};
  if (body.name !== undefined) {
    const name = parseName(body.name);
    if (!name) throw new CollabError("validation_error", "name must be 1..255");
    set.name = name;
  }
  if (body.goal !== undefined) {
    const goal = parseGoal(body.goal);
    if (goal === null) throw new CollabError("validation_error", "goal must be string (≤5000)");
    set.goal = goal ?? null;
  }
  if (body.description !== undefined) {
    const description = parseDescription(body.description);
    if (!description) throw new CollabError("validation_error", "description must be [{ kind?: 新增|调整|修复, text }]");
    set.description = description;
  }
  requireEditor(session, access, version);
  requireState("edit", version);
  requireRevMatch(version, expectedRev);
  await conditionalUpdate(version, "edit", set);
  return actionResult(access, vid, "draft");
}

export async function withdrawVersion(session: Session, vid: string, request: Request): Promise<Response> {
  const { access, version } = await loadForWrite(session, vid);
  const body = await readOptionalJson(request);
  requireAuthor(session, version);
  requireState("withdraw", version);
  requireRevMatch(version, parseRev(body.expectedRev));
  await conditionalUpdate(version, "withdraw", { state: "draft", submittedOid: null });
  return actionResult(access, vid, "draft");
}

export async function returnVersion(session: Session, vid: string, request: Request): Promise<Response> {
  const { access, version } = await loadForWrite(session, vid);
  const body = await readJsonBody(request);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > COLLAB_FIELD_LIMITS.returnReason) {
    throw new CollabError("validation_error", `reason required (1..${COLLAB_FIELD_LIMITS.returnReason})`);
  }
  requireReviewer(session, access);
  requireState("return", version);
  requireRevMatch(version, parseRev(body.expectedRev));
  await conditionalUpdate(version, "return", { state: "draft", submittedOid: null, lastReason: reason });
  return actionResult(access, vid, "draft");
}

/** 放弃 / 恢复：作者或项目创建者（admin 只能放弃自己的版本）。 */
function requireAuthorOrCreator(session: Session, access: ProjectAccess, v: VersionRow): void {
  if (v.authorId !== session.userId && access.project.ownerId !== session.userId) {
    throw new CollabError("forbidden_role", "只有版本作者或项目创建者可以执行此操作");
  }
}

export async function abandonVersion(session: Session, vid: string, request: Request): Promise<Response> {
  const { access, version } = await loadForWrite(session, vid);
  const body = await readOptionalJson(request);
  requireAuthorOrCreator(session, access, version);
  requireState("abandon", version);
  requireRevMatch(version, parseRev(body.expectedRev));
  await conditionalUpdate(version, "abandon", { state: "abandoned", submittedOid: null });
  return actionResult(access, vid, "abandoned");
}

export async function resumeVersion(session: Session, vid: string, request: Request): Promise<Response> {
  const { access, version } = await loadForWrite(session, vid);
  const body = await readOptionalJson(request);
  requireAuthorOrCreator(session, access, version);
  requireState("resume", version);
  requireRevMatch(version, parseRev(body.expectedRev));
  await conditionalUpdate(version, "resume", { state: "draft" });
  return actionResult(access, vid, "draft");
}

async function readOptionalJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fallthrough
  }
  throw new CollabError("validation_error", "body must be JSON object");
}

// ---------------------------------------------------------------------------------------------
// 申请定稿与审核（转给 gateway，主站不写这两步的状态，设计 T6b / T6c）

const submitKey = (opId: string) => `collab:submit:${opId}`;

/** opId 重放核对：属于同一项目、同一版本、同一操作人，否则 idempotency_conflict（设计 T5）。 */
async function findFinalizeReplay(opId: string, pid: string, vid: string, actorId: string) {
  const [a] = await db.select().from(collabFinalAttempts).where(eq(collabFinalAttempts.opId, opId)).limit(1);
  if (!a) return null;
  if (a.projectId !== pid || a.versionId !== vid || (a.reviewerId !== null && a.reviewerId !== actorId)) {
    throw new CollabError("idempotency_conflict", "opId 已用于其他操作");
  }
  return a;
}

async function findSubmitReplay(opId: string, pid: string, vid: string, actorId: string): Promise<ActionResponse | null> {
  const rows = await db
    .select({ userId: idempotencyKeys.userId, responseJson: idempotencyKeys.responseJson })
    .from(idempotencyKeys)
    .where(eq(idempotencyKeys.key, submitKey(opId)));
  if (rows.length === 0) return null;
  const r = rows[0]!;
  const saved = r.responseJson as { projectId?: string; versionId?: string; response?: ActionResponse };
  if (r.userId !== actorId || saved.projectId !== pid || saved.versionId !== vid || !saved.response) {
    throw new CollabError("idempotency_conflict", "opId 已用于其他操作");
  }
  return saved.response;
}

async function finalizeResult(access: ProjectAccess, vid: string, res: FinalizeResponse): Promise<Response> {
  if (res.state === "done") return actionResult(access, vid, "final", { attemptId: res.attemptId });
  if (res.state === "executing") {
    const r = await actionResult(access, vid, "executing", { attemptId: res.attemptId });
    return new Response(r.body, { status: 202, headers: r.headers });
  }
  // 定稿失败：版本已由 gateway 退回草稿并写入原因；失败码按 gateway 错误统一转出
  throw new GatewayRpcError(res.failCode, res.failReason, 409, { attemptId: res.attemptId, versionState: "draft" });
}

/** 主站 RPC 超时不判失败，只回「处理中」，客户端看版本详情（设计 T6c 幂等）。 */
async function callFinalize(access: ProjectAccess, vid: string, run: () => Promise<FinalizeResponse>): Promise<Response> {
  let res: FinalizeResponse;
  try {
    res = await run();
  } catch (e) {
    if (e instanceof GatewayRpcError && (e.code === "timeout" || e.code === "unavailable")) {
      const r = await actionResult(access, vid, "executing");
      return new Response(r.body, { status: 202, headers: r.headers });
    }
    throw e;
  }
  return finalizeResult(access, vid, res);
}

export async function submitVersion(session: Session, vid: string, request: Request): Promise<Response> {
  const { access, version } = await loadForWrite(session, vid);
  const pid = access.project.id;
  const body = await readJsonBody(request);
  const opId = parseOpId(body.opId);
  if (!opId) throw new CollabError("validation_error", "opId required (1..64 chars of A-Z a-z 0-9 _ . : -)");
  const expectedRev = parseRev(body.expectedRev);
  if (expectedRev === null) throw new CollabError("validation_error", "expectedRev required");
  // 不传 description 沿用当前描述（2026-12-01：避免外部工具漏传把描述清空）；传了整体替换
  const description = body.description === undefined ? descriptionOf(version) : parseDescription(body.description);
  if (!description) throw new CollabError("validation_error", "description must be [{ kind?: 新增|调整|修复, text }]");
  requireAuthor(session, version);

  const selfSubmit = version.authorId === access.project.ownerId;
  if (selfSubmit) {
    // 创建者自己的版本：申请即定稿（gateway finalize selfSubmit）
    const replay = await findFinalizeReplay(opId, pid, vid, session.userId);
    if (!replay) {
      requireState("submit", version);
      requireRevMatch(version, expectedRev);
    }
    return callFinalize(access, vid, () =>
      gateway.finalize(pid, vid, { opId, actorId: session.userId, expectedRev, selfSubmit: true, description }),
    );
  }

  const replay = await findSubmitReplay(opId, pid, vid, session.userId);
  if (replay) return Response.json(replay);
  requireState("submit", version);
  requireRevMatch(version, expectedRev);
  const res = await gateway.submit(pid, vid, { actorId: session.userId, expectedRev, description });
  const out = await actionResult(access, vid, "pending", { indexReport: res.indexReport });
  const response = (await out.clone().json()) as ActionResponse;
  await db
    .insert(idempotencyKeys)
    .values({ key: submitKey(opId), userId: session.userId, responseJson: { projectId: pid, versionId: vid, response } })
    .onDuplicateKeyUpdate({ set: { key: sql`\`key\`` } });
  return out;
}

export async function approveVersion(session: Session, vid: string, request: Request): Promise<Response> {
  const { access, version } = await loadForWrite(session, vid);
  const pid = access.project.id;
  const body = await readJsonBody(request);
  const opId = parseOpId(body.opId);
  if (!opId) throw new CollabError("validation_error", "opId required (1..64 chars of A-Z a-z 0-9 _ . : -)");
  const expectedRev = parseRev(body.expectedRev);
  if (expectedRev === null) throw new CollabError("validation_error", "expectedRev required");
  requireReviewer(session, access);
  const replay = await findFinalizeReplay(opId, pid, vid, session.userId);
  if (!replay) {
    requireState("approve", version);
    requireRevMatch(version, expectedRev);
  }
  return callFinalize(access, vid, () =>
    gateway.finalize(pid, vid, { opId, actorId: session.userId, expectedRev, selfSubmit: false }),
  );
}

// ---------------------------------------------------------------------------------------------
// 提交记录 / 差异 / 文件

export async function versionCommits(session: Session, vid: string): Promise<Response> {
  const { access, version } = await loadReadableVersion(vid, session.userId);
  requireReady(access);
  const ctx = await loadGitContext(access.project.id);
  const range = commitRange(version, ctx);
  if (range.exclude === range.to) return Response.json({ contractVersion: CV, commits: [], truncated: false });
  const log = await gateway.log(access.project.id, range.to, range.exclude);
  return Response.json({ contractVersion: CV, commits: log.commits, truncated: log.truncated });
}

/** 与目标线（默认）或与起点（?against=base）的文件级差异。 */
export async function versionDiff(session: Session, vid: string, url: URL): Promise<Response> {
  const { access, version } = await loadReadableVersion(vid, session.userId);
  requireReady(access);
  const ctx = await loadGitContext(access.project.id);
  const head = visibleOid(version, ctx);
  const against = url.searchParams.get("against");
  let base: string;
  if (against === "base") base = version.baseOid;
  else if (version.state === "final") base = ctx.doneByVersion.get(version.id)?.expectedOldOid ?? version.baseOid;
  else base = targetLineOf(version, ctx).baseOid;
  const diff = await gateway.diff(access.project.id, base, head);
  return Response.json({ contractVersion: CV, base, head, files: diff.files });
}
