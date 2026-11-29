import { MAIN_REF, maintRef } from "./refs";

/**
 * 目标线（设计 D7）：版本申请定稿后要并入的那条线。「落后」「请同步」「同步」都按目标线计算。
 *
 * 主版本：目标线永远是 main。
 * 修订版本（每次读取时计算）：
 *   series_final = 该系列最新一次成功定稿的提交
 *   if 该系列维护线已存在                 → maint/<系列ID>
 *   elif main 当前提交 == series_final     → main
 *   else                                  → maint/<系列ID>（首次在定稿事务中创建，起点 = series_final）
 */
export type TargetLineInput = {
  kind: "primary" | "revision";
  seriesId: string;
  mainOid: string;
  /** 该系列最新一次成功定稿的提交；主版本或尚未定稿的系列为 null */
  seriesFinalOid: string | null;
  /** 该系列维护线当前提交；不存在为 null */
  maintOid: string | null;
};

export type TargetLine = {
  /** 完整引用名 */
  ref: string;
  /** 目标线当前提交；首次维护线（尚不存在）为 null */
  currentOid: string | null;
  /** 祖先检查的基准：版本内容必须以它为祖先 */
  baseOid: string;
  /** 本次定稿是否首次创建维护线 */
  createsMaint: boolean;
};

export function computeTargetLine(i: TargetLineInput): TargetLine {
  if (i.kind === "primary") {
    return { ref: MAIN_REF, currentOid: i.mainOid, baseOid: i.mainOid, createsMaint: false };
  }
  if (!i.seriesFinalOid) throw new Error("revision requires a finalized series");
  if (i.maintOid) {
    return { ref: maintRef(i.seriesId), currentOid: i.maintOid, baseOid: i.maintOid, createsMaint: false };
  }
  if (i.mainOid === i.seriesFinalOid) {
    return { ref: MAIN_REF, currentOid: i.mainOid, baseOid: i.mainOid, createsMaint: false };
  }
  return { ref: maintRef(i.seriesId), currentOid: null, baseOid: i.seriesFinalOid, createsMaint: true };
}
