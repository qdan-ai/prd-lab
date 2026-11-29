import {
  ZERO_OID,
  canUseCollabGit,
  getCollabMembership,
  getCollabProject,
  parseCollabRef,
  db,
  type CollabVersion,
} from "@prd-lab/core";
import { getDraftsOf, getUserName, getVersionsByIds } from "./store";

/**
 * 推送检查（设计 T4.5 / T2 引用规则 / P2）。pre-receive 回调在项目锁内调用；任一条不允许就整批拒绝。
 *
 * | 引用                          | 规则                                                                 |
 * | refs/heads/versions/<版本ID>  | 仅 draft 状态的作者可更新（可强推）；不可删除、不可由推送创建          |
 * | main / maint/* / release/*    | 只由平台写，一律拒绝                                                   |
 * | 其他                          | 拒绝；原因里给出正确命令                                               |
 */

export type RefUpdate = { oldOid: string; newOid: string; ref: string };

const STATE_REASON: Record<Exclude<CollabVersion["state"], "draft">, string> = {
  pending: "已申请定稿，撤回后再改",
  finalizing: "版本正在定稿处理中，请稍后再试",
  final: "版本已定稿，不能再改；需要修改请在定稿卡上新增修订",
  abandoned: "版本已放弃，恢复为草稿后再推送",
};

export async function checkPush(projectId: string, userId: string, updates: RefUpdate[]): Promise<string | null> {
  const project = await getCollabProject(projectId);
  const membership = await getCollabMembership(projectId, userId);
  if (!project || !canUseCollabGit(project, membership)) {
    return membership.status === "removed" ? "你已不是本项目成员，推送被拒绝" : "没有本项目的推送权限，推送被拒绝";
  }
  if (updates.length === 0) return null;

  const versionIds = updates.map((u) => parseCollabRef(u.ref)).flatMap((p) => (p.kind === "version" ? [p.versionId] : []));
  const versions = new Map((await getVersionsByIds(projectId, versionIds)).map((v) => [v.id, v]));

  let hint: string | null = null;
  const pushHint = async () => {
    if (hint !== null) return hint;
    const drafts = await getDraftsOf(projectId, userId);
    const lines = ["请把内容推到自己的版本分支：git push origin HEAD:refs/heads/versions/<版本ID>，或使用 prd push。"];
    if (drafts.length) {
      lines.push("你的草稿版本：");
      for (const d of drafts) lines.push(`  ${d.number}：git push origin HEAD:refs/heads/versions/${d.id}`);
    } else {
      lines.push("你在本项目还没有草稿版本，请先在 PRD-Lab 新建版本。");
    }
    hint = lines.join("\n");
    return hint;
  };

  const reasons: string[] = [];
  for (const u of updates) {
    const parsed = parseCollabRef(u.ref);
    const del = u.newOid === ZERO_OID;
    switch (parsed.kind) {
      case "main":
        reasons.push(`拒绝 ${u.ref}：正式内容只能在审核通过后由平台写入。\n${await pushHint()}`);
        break;
      case "maint":
        reasons.push(`拒绝 ${u.ref}：维护线只能在订正定稿时由平台写入。\n${await pushHint()}`);
        break;
      case "release":
        reasons.push(`拒绝 ${u.ref}：定稿标签只能在定稿时由平台创建，不能推送、修改或删除。\n${await pushHint()}`);
        break;
      case "other":
        reasons.push(`拒绝 ${u.ref}：不允许推送这个引用。\n${await pushHint()}`);
        break;
      case "version": {
        const v = versions.get(parsed.versionId);
        if (!v) {
          reasons.push(`拒绝 ${u.ref}：本项目没有这个版本，请先在 PRD-Lab 新建版本。`);
        } else if (v.authorId !== userId) {
          reasons.push(`拒绝 ${u.ref}：只有版本作者 ${await getUserName(db, v.authorId)} 能推送这个版本。\n${await pushHint()}`);
        } else if (del) {
          reasons.push(`拒绝 ${u.ref}：版本分支不能删除；不再需要时请在 PRD-Lab 放弃版本。`);
        } else if (u.oldOid === ZERO_OID) {
          reasons.push(`拒绝 ${u.ref}：版本分支由平台在新建版本时创建，不能由推送创建。`);
        } else if (v.state !== "draft") {
          reasons.push(`拒绝 ${u.ref}：${STATE_REASON[v.state]}。`);
        }
        break;
      }
    }
  }
  if (reasons.length === 0) return null;
  return ["推送被拒绝，本次推送的所有引用都没有写入：", ...reasons].join("\n");
}
