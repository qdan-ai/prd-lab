"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { apiFetch, collabApi, collabKeys } from "@/lib/api-client";
import type { CollabMember, CollabRole, MembersResponse } from "@/components/collab/types";
import { MembersHeading, ROLE_LABEL, RoleSelect } from "./index";
import { MemberPicker, type Candidate } from "./member-picker";

/** 协同项目成员接口的错误 → 提示文字（与仓库团队不同的错误码）。 */
export function collabMemberErrorText(e: unknown): string {
  const err = (e ?? {}) as { error_code?: string; message?: string };
  switch (err.error_code) {
    case "not_found":
      return err.message === "该账号不是项目成员" ? "该账号不是项目成员" : "找不到这个账号，请对方先登录一次 PRD-Lab";
    case "name_conflict":
      return "这个账号已经是项目成员了";
    case "forbidden_role":
      return err.message?.includes("创建者") ? "负责人（项目创建者）的角色不能修改，也不能被移除" : "只有负责人可以管理成员";
    case "not_member":
      return "你已不是这个项目的成员";
    default:
      return "操作没有成功，请稍后再试";
  }
}

/** 候选名单里的「已在项目」标记按当前成员表实时算，加人或移除后不用重新拉名单。 */
export function markInTeam(accounts: Array<{ id: string; name: string }>, members: CollabMember[]): Candidate[] {
  const inTeam = new Set(members.map((m) => m.userId));
  return accounts.map((a) => ({ id: a.id, name: a.name, inTeam: inTeam.has(a.id) }));
}

export function collabRemoveConfirmText(name: string): string {
  return `${name} 将不能再拉取、推送和新建版本；已提交的版本与记录都会保留。若为团队可见项目，仅同部门同事及有该项目部门查看权限的成员仍可在网页上查看。`;
}

interface Props {
  project: { id: string; name: string };
  myRole: CollabRole;
  /** 负责人才有：全部账号（服务端渲染时给出） */
  accounts: Array<{ id: string; name: string }> | null;
}

/**
 * 协同项目的成员页：沿用团队成员页的界面（标题区、选人框、角色下拉、移除确认），
 * 数据走 /api/collab/v1/projects/:pid/members；没有「开启团队」步骤，也没有 G-canvas 进度列。
 */
export function CollabMembersView({ project, myRole, accounts }: Props) {
  const isLead = myRole === "lead";
  const key = collabKeys.members(project.id);
  const { data, error, mutate } = useSWR<MembersResponse>(key, (url: string) =>
    apiFetch<MembersResponse>(url, undefined, { silent: true }),
  );
  const members = useMemo(() => data?.members ?? [], [data]);
  const candidates = useMemo(() => (accounts ? markInTeam(accounts, members) : undefined), [accounts, members]);

  const [name, setName] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<CollabMember | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const onAdd = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setAdding(true);
    setAddError(null);
    try {
      await collabApi.addMember(project.id, { name: trimmed, role });
      toast.success(`已添加 ${trimmed}`);
      setName("");
    } catch (e) {
      setAddError(collabMemberErrorText(e));
    } finally {
      setAdding(false);
      await mutate();
    }
  };

  const onChangeRole = async (m: CollabMember, next: "admin" | "member") => {
    if (m.role === next) return;
    try {
      await collabApi.updateMember(project.id, m.userId, next);
      toast.success(`${m.name} 已改为${ROLE_LABEL[next]}`);
    } catch (e) {
      toast.error(collabMemberErrorText(e));
    }
    await mutate();
  };

  const onConfirmRemove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    try {
      await collabApi.removeMember(project.id, removing.userId);
      toast.success(`已移除 ${removing.name}`);
      setRemoving(null);
    } catch (e) {
      toast.error(collabMemberErrorText(e));
    } finally {
      setRemoveBusy(false);
    }
    await mutate();
  };

  return (
    <main className="w-full max-w-[880px] mx-auto px-4 sm:px-8 py-10 space-y-6" data-testid="team-members-page">
      <MembersHeading project={project} />

      {isLead ? (
        <section className="border border-ink-200 rounded-[var(--radius-lg)] p-5" data-testid="team-add-member">
          <h2 className="text-[14px] font-semibold text-ink-900 mb-3">添加成员</h2>
          <form
            className="flex items-stretch gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void onAdd();
            }}
          >
            <MemberPicker
              value={name}
              onChange={(next) => {
                setName(next);
                setAddError(null);
              }}
              candidates={candidates}
              loadFailed={accounts === null}
              disabled={adding}
            />
            <RoleSelect value={role} onChange={setRole} disabled={adding} testId="team-add-role" label="角色" />
            <Button type="submit" variant="primary" size="md" disabled={adding || !name.trim()} data-testid="team-add-submit">
              {adding ? "添加中..." : "添加"}
            </Button>
          </form>
          {addError ? (
            <p className="text-[12px] text-[color:var(--color-danger)] mt-2" role="alert" data-testid="team-add-error">
              {addError}
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="border border-ink-200 rounded-[var(--radius-lg)] p-5" data-testid="team-member-list">
        <div className="flex items-baseline justify-between gap-3 mb-3">
          <h2 className="text-[14px] font-semibold text-ink-900">
            成员 <span className="text-ink-500 font-normal tabular-nums">{members.length}</span>
          </h2>
          <span className="text-[12px] text-ink-500">成员可以拉取正式内容、新建自己的版本并申请定稿</span>
        </div>
        {error ? (
          <div className="text-[13px] text-ink-500 py-4 text-center">成员没有加载出来，请刷新重试</div>
        ) : members.length === 0 ? (
          <div className="text-[13px] text-ink-500 py-4 text-center">加载中...</div>
        ) : (
          <ul className="divide-y divide-ink-150">
            {members.map((m) => {
              const canEdit = isLead && m.role !== "lead";
              return (
                <li key={m.userId} className="flex items-center gap-3 py-3 text-[13px]" data-testid="team-member-row" data-user={m.name}>
                  <span className="w-28 shrink-0 font-medium text-ink-900 truncate">{m.name}</span>
                  <span className="w-24 shrink-0">
                    {canEdit ? (
                      <RoleSelect
                        value={m.role as "admin" | "member"}
                        onChange={(next) => void onChangeRole(m, next)}
                        testId="team-row-role"
                        label={`${m.name}的角色`}
                      />
                    ) : (
                      <span className="text-ink-700" data-testid="team-row-role-text">
                        {ROLE_LABEL[m.role]}
                      </span>
                    )}
                  </span>
                  <span className="flex-1" />
                  {canEdit ? (
                    <Button variant="ghost" size="sm" onClick={() => setRemoving(m)} data-testid="team-row-remove">
                      移除
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Dialog open={!!removing} onOpenChange={(o) => !o && !removeBusy && setRemoving(null)}>
        <DialogContent className="w-[480px] max-w-[calc(100vw-32px)] p-0 flex flex-col" data-testid="team-remove-dialog">
          <div className="px-6 pt-6 pb-5">
            <DialogTitle className="text-[16px]">移除成员 {removing?.name}</DialogTitle>
            <DialogDescription className="text-[13px] text-ink-500 mt-1">
              {removing ? collabRemoveConfirmText(removing.name) : null}
            </DialogDescription>
          </div>
          <div className="flex justify-end gap-2 px-6 py-4 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
            <Button variant="ghost" size="md" onClick={() => setRemoving(null)} disabled={removeBusy}>
              取消
            </Button>
            <Button
              variant="danger"
              size="md"
              onClick={onConfirmRemove}
              disabled={removeBusy}
              data-testid="team-remove-confirm"
              className="min-w-[72px]"
            >
              {removeBusy ? "移除中..." : "移除"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
