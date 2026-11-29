/**
 * 版本编号（设计 T2）：项目内唯一（含已放弃，大小写不敏感），不允许 `/`，
 * 且 `release/<编号>` 须是合法 Git 引用名；修订默认建议 `<父编号>.<序号>`（如 V1.3.1）。
 * 显示与排序用比较器 number-order/1。
 */

export const MAX_NUMBER_LENGTH = 128;

export type NumberCheck =
  | { ok: true; number: string; numberKey: string }
  | { ok: false; reason: string };

/** 校验并规范化编号：去首尾空白、NFC；返回存库用的原文与唯一键（小写）。 */
export function normalizeVersionNumber(input: string): NumberCheck {
  const number = input.trim().normalize("NFC");
  if (!number) return { ok: false, reason: "编号不能为空" };
  if ([...number].length > MAX_NUMBER_LENGTH) return { ok: false, reason: `编号不能超过 ${MAX_NUMBER_LENGTH} 个字符` };
  if (number.includes("/")) return { ok: false, reason: "编号不能包含 /" };
  // git check-ref-format 对单段名字的限制（release/<编号> 的最后一段）
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(number)) return { ok: false, reason: "编号不能包含空格或 ~ ^ : ? * [ \\ 等字符" };
  if (number.includes("..")) return { ok: false, reason: "编号不能包含 .." };
  if (number.includes("@{")) return { ok: false, reason: "编号不能包含 @{" };
  if (number === "@") return { ok: false, reason: "编号不能是 @" };
  if (number.startsWith(".") || number.endsWith(".")) return { ok: false, reason: "编号不能以 . 开头或结尾" };
  if (number.endsWith(".lock")) return { ok: false, reason: "编号不能以 .lock 结尾" };
  return { ok: true, number, numberKey: numberKeyOf(number) };
}

export function numberKeyOf(number: string): string {
  return number.normalize("NFC").toLowerCase();
}

/** 修订默认编号：父编号 + "." + 下一个未被占用的序号。taken 为项目内已占用的 numberKey 集合。 */
export function suggestRevisionNumber(parentNumber: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const candidate = `${parentNumber}.${n}`;
    if (!taken.has(numberKeyOf(candidate))) return candidate;
  }
}

// ---------------- number-order/1 ----------------

type Token = { num: bigint } | { text: string };

function naturalTokens(s: string): Token[] {
  const out: Token[] = [];
  for (const m of s.matchAll(/(\d+)|(\D+)/g)) {
    if (m[1] !== undefined) out.push({ num: BigInt(m[1]) });
    else out.push({ text: m[2]! });
  }
  return out;
}

function cmpCodepoints(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

function cmpNatural(a: string, b: string): number {
  const x = naturalTokens(a);
  const y = naturalTokens(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i]!;
    const q = y[i]!;
    if ("num" in p && "num" in q) {
      if (p.num !== q.num) return p.num < q.num ? -1 : 1;
    } else if ("num" in p) {
      return -1; // 数字在文字前
    } else if ("num" in q) {
      return 1;
    } else {
      const c = cmpCodepoints(p.text, q.text);
      if (c !== 0) return c;
    }
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

type Parsed =
  | { numeric: true; segs: bigint[]; pre: string | null; build: string | null }
  | { numeric: false };

const NUMERIC_RE = /^(\d+(?:\.\d+)*)(?:-([^+]+))?(?:\+(.+))?$/;

function parse(raw: string): Parsed {
  let s = raw.normalize("NFC");
  if (/^[vV]\d/.test(s)) s = s.slice(1);
  const m = NUMERIC_RE.exec(s);
  if (!m) return { numeric: false };
  return { numeric: true, segs: m[1]!.split(".").map((x) => BigInt(x)), pre: m[2] ?? null, build: m[3] ?? null };
}

function cmpPrerelease(a: string, b: string): number {
  const x = a.split(".");
  const y = b.split(".");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = cmpNatural(x[i]!, y[i]!);
    if (c !== 0) return c;
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

function cmpBytes(a: string, b: string): number {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return Buffer.compare(x, y);
}

/**
 * number-order/1：从小到大的全序（网页取倒序显示）。
 * 1. 比较前去掉开头单个 v/V（其后须是数字）；
 * 2. 能完整解析为「数字(.数字)*[-预发布][+构建]」的是数字型，排在其他编号之后；
 * 3. 数字型逐段按任意精度整数比较，缺段按 0；数值相同时正式 > 预发布；预发布逐段自然比较；构建只作平局键；
 * 4. 其他编号按自然顺序比较；
 * 5. 仍相同时比较原文字节，再比较 tieBreak（版本 ID），保证确定。
 */
export function compareVersionNumbers(a: string, b: string, tieA = "", tieB = ""): number {
  const pa = parse(a);
  const pb = parse(b);
  let c = 0;
  if (pa.numeric && !pb.numeric) c = 1;
  else if (!pa.numeric && pb.numeric) c = -1;
  else if (pa.numeric && pb.numeric) {
    const n = Math.max(pa.segs.length, pb.segs.length);
    for (let i = 0; i < n && c === 0; i++) {
      const x = pa.segs[i] ?? 0n;
      const y = pb.segs[i] ?? 0n;
      if (x !== y) c = x < y ? -1 : 1;
    }
    if (c === 0) {
      if (pa.pre === null && pb.pre !== null) c = 1;
      else if (pa.pre !== null && pb.pre === null) c = -1;
      else if (pa.pre !== null && pb.pre !== null) c = cmpPrerelease(pa.pre, pb.pre);
    }
    if (c === 0) {
      if (pa.build === null && pb.build !== null) c = -1;
      else if (pa.build !== null && pb.build === null) c = 1;
      else if (pa.build !== null && pb.build !== null) c = cmpNatural(pa.build, pb.build);
    }
  } else {
    c = cmpNatural(a.normalize("NFC"), b.normalize("NFC"));
  }
  if (c === 0) c = cmpBytes(a, b);
  if (c === 0) c = cmpBytes(tieA, tieB);
  return c;
}
