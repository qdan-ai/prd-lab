/**
 * 协同项目网页的视图模型（纯函数，无 React、无网络）：卡片主从展开、状态文案、按钮可见性、访客选版。
 * 设计：ai/specs/2026-11-29-collab-project-design.md P2 / P5 / P6 / P8；网页信息结构 R1（版本卡片线框，含 B 节修订）。
 *
 * 排序以服务端为准：`GET /projects/:pid/versions` 已按 number-order/1 给出「主版本倒序，修订紧跟其后（倒序）」，
 * 网页不重新排序，只保持这个顺序展开（比较器在 core，含 Buffer，不进客户端包）。
 */
import type {
  CollabRole,
  CollabVersionCard,
  CollabVersionState,
  CollabVisitorVersionCard,
  DescriptionItem,
} from "./types";

/** 卡片数据：访客卡是成员卡的子集，成员侧多出作者、提交数、落后、原因与 rev。 */
export type CardLike = CollabVisitorVersionCard &
  Partial<Pick<CollabVersionCard, "author" | "commitCount" | "behindTarget" | "lastReason" | "rev">>;
export type CardGroup<C extends CardLike = CardLike> = C & { revisions: C[] };

// ---------------- 状态 ----------------

export type StateTone = "neutral" | "warning" | "success" | "muted";
export type StateView = { label: string; tone: StateTone; processing: boolean };

/** 界面只有草稿 / 待审核 / 定稿三种；finalizing 显示为「待审核」并标「定稿处理中」。 */
export function stateView(state: CollabVersionState): StateView {
  switch (state) {
    case "draft":
      return { label: "草稿", tone: "neutral", processing: false };
    case "pending":
      return { label: "待审核", tone: "warning", processing: false };
    case "finalizing":
      return { label: "待审核", tone: "warning", processing: true };
    case "final":
      return { label: "定稿", tone: "success", processing: false };
    case "abandoned":
      return { label: "已放弃", tone: "muted", processing: false };
  }
}

// ---------------- 主从展开 ----------------

export type CardRow<C extends CardLike = CardLike> = { card: C; depth: 0 | 1; group: CardGroup<C> };

/**
 * 按服务端顺序展开为「主版本 → 其修订」的行。已放弃的版本默认不显示（P2），可切换查看。
 * 已放弃的主版本不可能有修订（修订只从定稿开），整组一起隐藏。
 */
export function flattenCards<C extends CardLike>(groups: CardGroup<C>[], opts: { showAbandoned: boolean }): CardRow<C>[] {
  const rows: CardRow<C>[] = [];
  for (const group of groups) {
    const visibleRevisions = group.revisions.filter((r) => opts.showAbandoned || r.state !== "abandoned");
    if (!opts.showAbandoned && group.state === "abandoned" && visibleRevisions.length === 0) continue;
    rows.push({ card: group, depth: 0, group });
    for (const r of visibleRevisions) rows.push({ card: r, depth: 1, group });
  }
  return rows;
}

/** 该系列当前定稿（最近一次成功定稿）的版本 ID；「新增修订」只出现在这张卡上（D7：修订起点固定为系列当前定稿）。 */
export function seriesCurrentFinalId(group: CardGroup): string | null {
  let best: CardLike | null = null;
  for (const c of [group, ...group.revisions]) {
    if (c.state !== "final" || !c.finalizedAt) continue;
    if (!best || c.finalizedAt > best.finalizedAt!) best = c;
  }
  return best?.id ?? null;
}

/** 在列表里按 ID 找卡（修订卡用它显示来源编号）。 */
export function findCard<C extends CardLike>(groups: CardGroup<C>[], id: string | null): C | null {
  if (!id) return null;
  for (const g of groups) {
    if (g.id === id) return g;
    const r = g.revisions.find((x) => x.id === id);
    if (r) return r;
  }
  return null;
}

/**
 * 修订默认编号的基础：系列主版本的编号（seriesId = 主版本 ID）。在修订 V1.0.1 上再修订，默认是 V1.0.2 而不是 V1.0.1.1（验收 P-11）。
 * 修订的起点仍是系列当前定稿，与编号无关。
 */
export function revisionBaseNumber(groups: CardGroup[], card: Pick<CardLike, "seriesId" | "number">): string {
  return findCard(groups, card.seriesId)?.number ?? card.number;
}

/** 项目内已占用的编号（用于修订默认编号建议；已放弃的也占用，列表未含时由服务端 number_conflict 兜底）。 */
export function takenNumbers(groups: CardGroup[]): string[] {
  return groups.flatMap((g) => [g.number, ...g.revisions.map((r) => r.number)]);
}

/**
 * 修订默认编号：`<主版本编号>.<序号>`，取第一个未被占用的（大小写不敏感）；调用方传入主版本编号（见 revisionBaseNumber）。
 * 与 core `suggestRevisionNumber` 同一规则；core 模块含服务端依赖，不进客户端包，这里保留同形实现。
 */
export function suggestRevisionNumber(parentNumber: string, taken: readonly string[]): string {
  const keys = new Set(taken.map((t) => t.normalize("NFC").toLowerCase()));
  for (let n = 1; ; n++) {
    const candidate = `${parentNumber}.${n}`;
    if (!keys.has(candidate.normalize("NFC").toLowerCase())) return candidate;
  }
}

// ---------------- 卡片提示与按钮 ----------------

export type CardNote = { tone: "info" | "warning" | "danger"; text: string; testId: string };

/** 卡片上的提示行：修订来源、落后、最近退回或失败原因、定稿处理中。访客模式只保留修订来源。 */
export function cardNotes(card: CardLike, sourceNumber: string | null, mode: "member" | "visitor"): CardNote[] {
  const notes: CardNote[] = [];
  if (card.kind === "revision" && sourceNumber) {
    notes.push(
      card.onMaintenance
        ? { tone: "info", text: `基于 ${sourceNumber} 订正，不随新版更新`, testId: "collab-card-maint" }
        : { tone: "info", text: `修订自 ${sourceNumber}`, testId: "collab-card-source" },
    );
  }
  if (mode === "visitor") return notes;
  if (card.state === "finalizing") {
    notes.push({ tone: "info", text: "定稿处理中", testId: "collab-card-finalizing" });
  }
  if ((card.state === "draft" || card.state === "pending") && card.behindTarget) {
    notes.push({ tone: "warning", text: "正式内容已更新，请同步后再提交", testId: "collab-card-behind" });
  }
  if (card.state === "draft" && card.lastReason) {
    notes.push({ tone: "danger", text: `上次未通过：${card.lastReason}`, testId: "collab-card-reason" });
  }
  return notes;
}

export type Viewer = {
  userId: string;
  /** 项目创建者（唯一审核人） */
  isCreator: boolean;
  /** 当前有效成员（lead / admin / member） */
  isMember: boolean;
  /** 项目管理员（admin）：可编辑所有人的版本信息 */
  isAdmin?: boolean;
};

export type CardActions = {
  /** 作者的草稿：非创建者「申请定稿」，创建者自己的版本免审「定稿」 */
  submit: "申请定稿" | "定稿" | null;
  withdraw: boolean;
  abandon: boolean;
  resume: boolean;
  /** 仅项目创建者，且版本待审核（定稿处理中不再显示） */
  review: boolean;
  addRevision: boolean;
  /** 改名称、目标、描述：仅草稿；作者，或项目创建者、管理员（与 PATCH /versions/:vid 一致；待审核先撤回，定稿后随封版固定） */
  edit: boolean;
};

export const NO_ACTIONS: CardActions = {
  submit: null,
  withdraw: false,
  abandon: false,
  resume: false,
  review: false,
  addRevision: false,
  edit: false,
};

/**
 * 按钮可见性（P2 状态 × P6 权限）：
 * - 申请定稿 / 撤回：作者；
 * - 放弃 / 恢复：作者或项目创建者（admin、member 只能动自己的）；
 * - 审核：仅项目创建者；
 * - 新增修订：任何成员，只在该系列当前定稿卡上；
 * - 编辑（名称、目标、描述）：仅草稿；作者，或项目创建者、管理员（可编辑所有人的）；
 * 仓库未就绪时一律不给写操作。team 项目的非成员只能看。
 */
export function cardActions(
  card: CollabVersionCard,
  viewer: Viewer,
  opts: { isSeriesCurrentFinal: boolean; repoReady: boolean },
): CardActions {
  if (!viewer.isMember || !opts.repoReady) return NO_ACTIONS;
  const isAuthor = card.author.id === viewer.userId;
  const authorOrCreator = isAuthor || viewer.isCreator;
  return {
    submit: isAuthor && card.state === "draft" ? (viewer.isCreator ? "定稿" : "申请定稿") : null,
    withdraw: isAuthor && card.state === "pending",
    abandon: authorOrCreator && (card.state === "draft" || card.state === "pending"),
    resume: authorOrCreator && card.state === "abandoned",
    review: viewer.isCreator && card.state === "pending",
    addRevision: card.state === "final" && opts.isSeriesCurrentFinal,
    edit: card.state === "draft" && (authorOrCreator || viewer.isAdmin === true),
  };
}

/** 「查看」：还没有上传过内容时置灰并提示「等待首次上传」。 */
export function viewButton(card: Pick<CardLike, "hasContent">): { enabled: boolean; hint: string | null } {
  return card.hasContent ? { enabled: true, hint: null } : { enabled: false, hint: "等待首次上传" };
}

/** 定稿处理中需要轮询版本详情，直到离开 finalizing。 */
export function needsPolling(card: Pick<CardLike, "state">): boolean {
  return card.state === "finalizing";
}

// ---------------- 项目级 ----------------

/** 新建协同项目后的成功提示；仓库初始化失败时不提示成功（项目页显示失败条与重试）。 */
export function createdProjectNotice(repoStatus: "initializing" | "ready" | "failed" | undefined): string | null {
  return repoStatus === "failed" ? null : "协同项目已创建";
}

export function isMemberRole(role: CollabRole | null): boolean {
  return role !== null;
}

/** 分享管理：lead / admin */
export function canManageShares(role: CollabRole | null): boolean {
  return role === "lead" || role === "admin";
}

/** 复制拉取命令（成员才有 Git 地址） */
export function pullCommand(gitUrl: string | null): string | null {
  return gitUrl ? `git clone ${gitUrl}` : null;
}

/** 「复制给 Agent」取哪个版本的上下文：正式内容所在版本，没有定稿时取列表第一张卡。 */
export function agentPromptVersionId(officialVersionId: string | null, groups: CardGroup[]): string | null {
  return officialVersionId ?? groups[0]?.id ?? null;
}

// ---------------- 版本描述 ----------------

const KIND_PREFIX = /^(新增|调整|修复)\s*[：:]\s*/;
const BULLET = /^\s*(?:[-*•]|\d+[.、])\s+/;

/** 文本框 → 描述条目：一行一条；行首「新增：/调整：/修复：」识别为标签；空行忽略。 */
export function parseDescriptionText(text: string): DescriptionItem[] {
  const items: DescriptionItem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(BULLET, "").trim();
    if (!line) continue;
    const m = KIND_PREFIX.exec(line);
    if (m) {
      const rest = line.slice(m[0].length).trim();
      if (rest) items.push({ kind: m[1] as DescriptionItem["kind"], text: rest });
    } else {
      items.push({ text: line });
    }
  }
  return items;
}

/**
 * 显示用：拆出条目的标签。存储只认「新增 / 调整 / 修复」三种 kind（接口与封版约定）；
 * 其他「短前缀＋冒号」开头的条目（如「优化：起飞」）也显示成标签，原文不变。
 * 前缀 1～6 个字、不含空白与标点、不能全是数字；冒号两边紧挨数字的是时间或比例（「周五10:00」「比例1:2」），
 * 不当标签；冒号后要有内容且不是「//」（避开网址）。
 */
const TAG_PREFIX = /^([^\s：:，,。.、；;/（）()「」【】\[\]]{1,6})\s*[：:]\s*(\S[\s\S]*)$/;
export function descriptionTag(item: DescriptionItem): { tag: string | null; text: string } {
  if (item.kind) return { tag: item.kind, text: item.text };
  const m = TAG_PREFIX.exec(item.text);
  if (!m || /^\d+$/.test(m[1]!) || m[2]!.startsWith("//") || (/\d$/.test(m[1]!) && /^\d/.test(m[2]!))) {
    return { tag: null, text: item.text };
  }
  return { tag: m[1]!, text: m[2]! };
}

/** 描述条目 → 文本框内容（parseDescriptionText 的逆） */
export function formatDescriptionText(items: readonly DescriptionItem[]): string {
  return items.map((d) => (d.kind ? `${d.kind}：${d.text}` : d.text)).join("\n");
}

// ---------------- 访客 ----------------

export type VisitorSelection<C extends CardLike> =
  | { mode: "list" }
  | { mode: "version"; card: C }
  /** `?version=` 无效（已放弃、别项目、不存在）→ 回到列表 */
  | { mode: "back" };

export function resolveVisitorSelection<C extends CardLike>(
  groups: CardGroup<C>[],
  versionParam: string | null,
): VisitorSelection<C> {
  if (versionParam === null || versionParam === "") return { mode: "list" };
  const card = findCard(groups, versionParam);
  if (!card || card.state === "abandoned") return { mode: "back" };
  return { mode: "version", card };
}

// ---------------- 错误文案 ----------------

const HAS_CJK = /[一-鿿]/;

const ERROR_TEXT: Record<string, string> = {
  version_not_draft: "版本已不是草稿，请刷新后再试",
  version_pending: "已申请定稿，撤回后再改",
  version_finalizing: "定稿处理中，请稍后再试",
  behind_target: "正式内容已更新，请同步后再申请",
  maint_contaminated: "订正里混入了新版本内容",
  index_invalid: "项目索引（AGENTS.md）不合格，请补一次提交后再申请",
  number_conflict: "编号已被本项目的其他版本使用",
  repo_busy: "正在处理其他操作，请稍后重试",
  repo_not_ready: "仓库还在初始化，请稍后再试",
  gateway_unavailable: "服务暂时不可用，请稍后重试",
  idempotency_conflict: "操作冲突，请刷新后重试",
  state_changed: "版本状态已变化，已为你刷新",
  forbidden_role: "没有权限执行此操作",
  not_found: "对象不存在或无权访问",
  unauthorized: "请先登入",
  validation_error: "提交内容有误",
  name_conflict: "同名已存在",
  network_error: "网络错误，请重试",
};

/** 接口错误 → 提示文字。服务端给了中文说明时优先用它（如编号校验原因），否则用通用文案。 */
export function collabErrorText(err: unknown): string {
  const e = (err ?? {}) as { error_code?: string; message?: string };
  if (e.message && HAS_CJK.test(e.message)) return e.message;
  return (e.error_code && ERROR_TEXT[e.error_code]) || "操作没有成功，请稍后再试";
}
