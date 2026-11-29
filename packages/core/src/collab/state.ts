/**
 * 版本状态（设计 P2）。界面只有草稿 / 待审核 / 定稿三种；finalizing 是内部状态，界面显示「待审核（定稿处理中）」。
 * 状态写入一律 `WHERE state=? AND rev=?` 条件更新并 rev+1（设计 T4.4 状态写入通则）。
 */

export const COLLAB_VERSION_STATES = ["draft", "pending", "finalizing", "final", "abandoned"] as const;
export type CollabVersionState = (typeof COLLAB_VERSION_STATES)[number];

export const STATE_LABEL: Record<CollabVersionState, string> = {
  draft: "草稿",
  pending: "待审核",
  finalizing: "待审核",
  final: "定稿",
  abandoned: "已放弃",
};

/** 版本作者只有在草稿状态才能推送（可强推）。 */
export function authorCanPush(state: CollabVersionState): boolean {
  return state === "draft";
}

export type CollabVersionAction =
  | "edit" // 改名称 / 目标 / 描述
  | "submit" // 申请定稿（创建者自己的版本直接定稿）
  | "withdraw"
  | "approve"
  | "return"
  | "abandon"
  | "resume";

/** 各动作允许的当前状态。角色限制另见 permissions。 */
export const ACTION_FROM_STATES: Record<CollabVersionAction, readonly CollabVersionState[]> = {
  edit: ["draft"],
  submit: ["draft"],
  withdraw: ["pending"],
  approve: ["pending"],
  return: ["pending"],
  abandon: ["draft", "pending"],
  resume: ["abandoned"],
};

export function actionAllowed(action: CollabVersionAction, state: CollabVersionState): boolean {
  return ACTION_FROM_STATES[action].includes(state);
}
