/** 部门与团队可见范围公共常量与类型（设计 ai/specs/2026-12-10-user-department-and-project-tabs-design.md v4.1） */

export const RESERVED_DEPARTMENT_NAME = "未归属";

export type TeamViewScope = "own_dept" | "custom" | "all";

export type DepartmentRef = {
  id: string;
  name: string;
};

const zhDeptCollator = new Intl.Collator("zh-Hans-CN");

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/**
 * 解析常见中文数字（0..9999，如 一..十、十一、二十、二十三、一百零五）。
 * 无法解析为规范整数时返回 null。
 */
function parseChineseNumber(raw: string): number | null {
  if (!raw) return null;
  if (raw.length === 1 && raw in CN_DIGITS) return CN_DIGITS[raw]!;
  if (raw === "十") return 10;

  let total = 0;
  let current = 0;
  let hasUnit = false;
  let sawAny = false;

  for (const ch of raw) {
    if (ch in CN_DIGITS) {
      const d = CN_DIGITS[ch]!;
      if (sawAny && current !== 0 && !hasUnit) return null;
      current = d;
      sawAny = true;
      hasUnit = false;
    } else if (ch === "十") {
      total += (current === 0 ? 1 : current) * 10;
      current = 0;
      hasUnit = true;
      sawAny = true;
    } else if (ch === "百") {
      if (current === 0) return null;
      total += current * 100;
      current = 0;
      hasUnit = true;
      sawAny = true;
    } else if (ch === "千") {
      if (current === 0) return null;
      total += current * 1000;
      current = 0;
      hasUnit = true;
      sawAny = true;
    } else {
      return null;
    }
  }
  return total + current;
}

type DeptNameToken =
  | { kind: 0; num: number; raw: string }
  | { kind: 1; text: string };

const DEPT_TOKEN_RE = /(\d+|[零〇一二三四五六七八九十百千]+)/g;
const CN_NUM_UNIT_AFTER = /^[部组队室科处厂区中心线期版级类号车间院]/;

function tokenizeDepartmentName(input: string): DeptNameToken[] {
  const tokens: DeptNameToken[] = [];
  let lastIndex = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === 1) {
      prev.text += text;
    } else {
      tokens.push({ kind: 1, text });
    }
  };

  for (const match of input.matchAll(DEPT_TOKEN_RE)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const end = start + raw.length;
    if (start > lastIndex) {
      pushText(input.slice(lastIndex, start));
    }

    if (/^\d+$/.test(raw)) {
      tokens.push({ kind: 0, num: Number.parseInt(raw, 10), raw });
    } else {
      const after = input.slice(end);
      const isContextualNumber =
        start > 0 || after.length === 0 || CN_NUM_UNIT_AFTER.test(after);
      const parsed = isContextualNumber ? parseChineseNumber(raw) : null;
      if (parsed !== null) {
        tokens.push({ kind: 0, num: parsed, raw });
      } else {
        pushText(raw);
      }
    }
    lastIndex = end;
  }

  if (lastIndex < input.length) {
    pushText(input.slice(lastIndex));
  }
  return tokens;
}

/**
 * 部门名称自然排序比较器（前后端共用）：
 * 在 zh-Hans-CN 拼音序基础上识别中文数字与阿拉伯数字自然序（如 开发一部 → 开发二部 → … → 开发十部），
 * 基于确定性词元序列的字典序，严格满足弱全序（传递性、反对称性、确定性）。
 */
export function compareDepartmentNames(a: string, b: string): number {
  if (a === b) return 0;
  const ta = tokenizeDepartmentName(a);
  const tb = tokenizeDepartmentName(b);
  const len = Math.min(ta.length, tb.length);

  for (let i = 0; i < len; i++) {
    const segA = ta[i]!;
    const segB = tb[i]!;
    if (segA.kind !== segB.kind) {
      return segA.kind - segB.kind;
    }
    if (segA.kind === 0 && segB.kind === 0) {
      if (segA.num !== segB.num) return segA.num - segB.num;
      const rawDiff = zhDeptCollator.compare(segA.raw, segB.raw);
      if (rawDiff !== 0) return rawDiff;
    } else if (segA.kind === 1 && segB.kind === 1) {
      const textDiff = zhDeptCollator.compare(segA.text, segB.text);
      if (textDiff !== 0) return textDiff;
    }
  }
  return ta.length - tb.length || zhDeptCollator.compare(a, b);
}

/**
 * 2026-12-11 用户确认的 13 个初始部门清单（固定标准 UUID v4，随迁移 0012 幂等导入）。
 * 注意：按组织编制清单本身不含「开发九部」。
 */
export const INITIAL_DEPARTMENTS: ReadonlyArray<DepartmentRef> = [
  { id: "11000000-0000-4000-8000-000000000001", name: "开发一部" },
  { id: "11000000-0000-4000-8000-000000000002", name: "开发二部" },
  { id: "11000000-0000-4000-8000-000000000003", name: "开发三部" },
  { id: "11000000-0000-4000-8000-000000000004", name: "开发四部" },
  { id: "11000000-0000-4000-8000-000000000005", name: "开发五部" },
  { id: "11000000-0000-4000-8000-000000000006", name: "开发六部" },
  { id: "11000000-0000-4000-8000-000000000007", name: "开发七部" },
  { id: "11000000-0000-4000-8000-000000000008", name: "开发八部" },
  { id: "11000000-0000-4000-8000-000000000010", name: "开发十部" },
  { id: "11000000-0000-4000-8000-000000000011", name: "综合产品部" },
  { id: "11000000-0000-4000-8000-000000000012", name: "科技运营部" },
  { id: "11000000-0000-4000-8000-000000000013", name: "数据运营管理部" },
  { id: "11000000-0000-4000-8000-000000000014", name: "科技研发部" },
] as const;
