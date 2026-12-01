/** 测试用版本卡构造（仅测试引用）。 */
import type { CollabVersionCard } from "./types";
import type { CardGroup } from "./view-model";

export const OWNER = "u-owner";
export const ADMIN = "u-admin";
export const MEMBER = "u-member";

let seq = 0;
export function card(over: Partial<CollabVersionCard> = {}): CollabVersionCard {
  seq += 1;
  const id = over.id ?? `v${seq}`;
  return {
    id,
    branch: `refs/heads/versions/${id}`,
    projectId: "p1",
    seriesId: over.seriesId ?? id,
    kind: "primary",
    sourceFinalId: null,
    number: `V${seq}`,
    name: `版本${seq}`,
    goal: null,
    description: [],
    state: "draft",
    author: { id: MEMBER, name: "小林" },
    headOid: "a".repeat(40),
    hasContent: true,
    behindTarget: false,
    onMaintenance: false,
    commitCount: 0,
    lastReason: null,
    finalizedAt: null,
    tagName: null,
    rev: 0,
    updatedAt: "2026-11-29T00:00:00.000Z",
    ...over,
  };
}
export const group = (c: CollabVersionCard, revisions: CollabVersionCard[] = []): CardGroup<CollabVersionCard> => ({ ...c, revisions });

