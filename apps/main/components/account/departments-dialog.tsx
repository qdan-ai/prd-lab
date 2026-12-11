"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useModalStack } from "@/components/modal-stack";
import { accountsApi, mutateKeys, type ApiError, type DepartmentItem } from "@/lib/api-client";
import { accountErrorMessage } from "@/lib/account-ui/feedback";
import { AccountNotice } from "./form-parts";
import { sortDepartmentsByName, validateDepartmentName } from "./department-helpers";

export function DepartmentsDialog({
  departments,
  onClose,
  returnFocus,
  onFilterByDepartment,
}: {
  departments: DepartmentItem[];
  onClose: () => void;
  returnFocus: () => void;
  onFilterByDepartment: (deptId: string) => void;
}) {
  const sortedDepartments = useMemo(() => sortDepartmentsByName(departments), [departments]);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DepartmentItem | null>(null);
  const [error, setError] = useState("");

  const busy = useRef(false);
  const createInputRef = useRef<HTMLInputElement | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);

  const anyPending = creating || renamingId !== null;

  const close = () => {
    if (busy.current || deleteTarget) return;
    onClose();
  };

  useModalStack(true, () => {
    if (deleteTarget) return false;
    if (editingId !== null && !busy.current) {
      setEditingId(null);
      setEditingName("");
      setError("");
      return true;
    }
    close();
    return true;
  });

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const invalid = validateDepartmentName(newName, sortedDepartments);
    if (invalid) {
      setError(invalid);
      return;
    }
    const trimmed = newName.trim();
    busy.current = true;
    setCreating(true);
    setError("");
    try {
      const result = await accountsApi.createDepartment(trimmed);
      setNewName("");
      toast.success(`已新建部门「${result.department.name}」`);
    } catch (err) {
      setError(accountErrorMessage(err));
      if ((err as Partial<ApiError> | null)?.error_code === "department_name_taken") {
        mutateKeys(["/api/v1/admin/departments"]);
      }
    } finally {
      busy.current = false;
      setCreating(false);
    }
  }

  function startRename(dept: DepartmentItem) {
    if (busy.current) return;
    setError("");
    setEditingId(dept.id);
    setEditingName(dept.name);
  }

  function cancelRename() {
    if (busy.current) return;
    setEditingId(null);
    setEditingName("");
    setError("");
  }

  async function handleRenameSubmit(event: FormEvent<HTMLFormElement>, dept: DepartmentItem) {
    event.preventDefault();
    if (busy.current) return;
    const trimmed = editingName.trim();
    if (trimmed === dept.name) {
      setEditingId(null);
      setEditingName("");
      setError("");
      return;
    }
    const invalid = validateDepartmentName(editingName, sortedDepartments, dept.id);
    if (invalid) {
      setError(invalid);
      return;
    }
    busy.current = true;
    setRenamingId(dept.id);
    setError("");
    try {
      const result = await accountsApi.renameDepartment(dept.id, trimmed);
      setEditingId(null);
      setEditingName("");
      toast.success(`已将部门重命名为「${result.department.name}」`);
    } catch (err) {
      setError(accountErrorMessage(err));
      if ((err as Partial<ApiError> | null)?.error_code === "department_not_found") {
        setEditingId(null);
        setEditingName("");
        mutateKeys(["/api/v1/admin/users", "/api/v1/admin/departments"]);
      }
    } finally {
      busy.current = false;
      setRenamingId(null);
    }
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent
          className="w-[580px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-32px)] flex flex-col p-0"
          showClose={!anyPending && !deleteTarget}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus();
          }}
        >
          <div className="px-6 pt-5 pb-4 border-b border-ink-150">
            <DialogTitle className="pr-6">
              管理部门（{sortedDepartments.length}）
            </DialogTitle>
            <DialogDescription>
              按自然顺序排列。仍有活跃成员或活跃历史项目的部门不可直接删除；删除空部门时会自动解绑已归档引用并清理额外可见授权。
            </DialogDescription>
          </div>

          <div className="px-6 py-4 flex-1 min-h-0 flex flex-col gap-3">
            <form onSubmit={handleCreate} className="flex items-center gap-2 shrink-0">
              <Input
                ref={createInputRef}
                value={newName}
                onChange={(event) => {
                  setNewName(event.target.value);
                  if (error) setError("");
                }}
                placeholder="输入新部门名称（1–64 字，不能叫「未归属」）"
                aria-label="新部门名称"
                maxLength={64}
                disabled={anyPending}
                className="flex-1 text-[13px]"
              />
              <Button type="submit" disabled={anyPending} className="shrink-0">
                {creating ? "创建中…" : "新建部门"}
              </Button>
            </form>

            {error && <AccountNotice error>{error}</AccountNotice>}

            {sortedDepartments.length === 0 ? (
              <div className="rounded-[var(--radius-md)] border border-dashed border-ink-200 bg-ink-50 py-10 text-center text-[12.5px] text-ink-500">
                暂无部门，请在上方输入名称新建第一个部门。
              </div>
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto rounded-[var(--radius-md)] border border-ink-200 bg-white divide-y divide-ink-150">
                {sortedDepartments.map((dept) => {
                  const isEditing = editingId === dept.id;
                  const isSavingRename = renamingId === dept.id;
                  const deleteBlockedReason =
                    dept.memberCount > 0
                      ? "该部门下仍有活跃成员，请先将其移出后再删除"
                      : dept.projectCount > 0
                        ? "该部门下仍有活跃历史项目，暂不可删除"
                        : null;
                  const hasArchived =
                    dept.archivedMemberCount > 0 || dept.archivedProjectCount > 0;

                  return (
                    <div
                      key={dept.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-ink-50/80 transition-colors"
                    >
                      {isEditing ? (
                        <form
                          onSubmit={(event) => handleRenameSubmit(event, dept)}
                          className="flex items-center gap-2 flex-1 min-w-0"
                        >
                          <Input
                            value={editingName}
                            onChange={(event) => {
                              setEditingName(event.target.value);
                              if (error) setError("");
                            }}
                            aria-label={`重命名部门 ${dept.name}`}
                            maxLength={64}
                            disabled={isSavingRename}
                            autoFocus
                            className="h-7 text-[12.5px] flex-1"
                          />
                          <Button
                            type="submit"
                            size="sm"
                            disabled={isSavingRename}
                            className="shrink-0"
                          >
                            {isSavingRename ? "保存中…" : "保存"}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={isSavingRename}
                            onClick={cancelRename}
                            className="shrink-0"
                          >
                            取消
                          </Button>
                        </form>
                      ) : (
                        <>
                          <div className="min-w-0 flex-1">
                            <div
                              className="text-[13px] font-medium text-ink-900 truncate"
                              title={dept.name}
                            >
                              {dept.name}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-500 tabular-nums">
                              <span>
                                成员{" "}
                                {dept.memberCount > 0 ? (
                                  <button
                                    type="button"
                                    className="text-ink-800 underline underline-offset-2 hover:text-ink-950 cursor-pointer"
                                    onClick={() => {
                                      onFilterByDepartment(dept.id);
                                      onClose();
                                    }}
                                  >
                                    {dept.memberCount} 人
                                  </button>
                                ) : (
                                  "0 人"
                                )}
                              </span>
                              <span className="text-ink-300" aria-hidden>
                                ·
                              </span>
                              <span>项目 {dept.projectCount} 个</span>
                              {hasArchived && (
                                <>
                                  <span className="text-ink-300" aria-hidden>
                                    ·
                                  </span>
                                  <span className="text-ink-400">
                                    含归档 {dept.archivedMemberCount} 人 / {dept.archivedProjectCount} 项
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={anyPending}
                              className="text-ink-600 hover:text-ink-900"
                              onClick={() => startRename(dept)}
                            >
                              重命名
                            </Button>
                            {deleteBlockedReason ? (
                              <span
                                title={deleteBlockedReason}
                                aria-label={`无法删除「${dept.name}」：${deleteBlockedReason}`}
                                className="inline-flex items-center justify-center min-w-[52px] px-2 h-7 text-[11.5px] text-ink-400 cursor-not-allowed select-none"
                              >
                                占用中
                              </span>
                            ) : (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={anyPending}
                                className="min-w-[52px] justify-center text-ink-500 hover:text-[color:var(--color-danger)] hover:bg-[color:var(--color-danger-bg)]"
                                onClick={(event) => {
                                  deleteTriggerRef.current = event.currentTarget;
                                  setError("");
                                  setDeleteTarget(dept);
                                }}
                              >
                                删除
                              </Button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex justify-end px-6 py-3.5 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
            <Button variant="secondary" disabled={anyPending} onClick={close}>
              完成
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {deleteTarget && (
        <DeleteDepartmentConfirmDialog
          key={deleteTarget.id}
          department={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          returnFocus={() => {
            if (deleteTriggerRef.current?.isConnected) {
              deleteTriggerRef.current.focus();
            } else {
              createInputRef.current?.focus();
            }
          }}
        />
      )}
    </>
  );
}

function DeleteDepartmentConfirmDialog({
  department,
  onClose,
  returnFocus,
}: {
  department: DepartmentItem;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");

  const close = () => {
    if (!busy.current) onClose();
  };

  useModalStack(true, () => {
    close();
    return true;
  });

  async function confirmDelete() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await accountsApi.deleteDepartment(department.id);
      toast.success(`已删除部门「${department.name}」`);
      busy.current = false;
      onClose();
    } catch (err) {
      setError(accountErrorMessage(err));
      const code = (err as Partial<ApiError> | null)?.error_code;
      if (
        code === "department_has_members" ||
        code === "department_has_projects" ||
        code === "department_not_found"
      ) {
        mutateKeys(["/api/v1/admin/users", "/api/v1/admin/departments"]);
      }
      busy.current = false;
      setPending(false);
    }
  }

  const hasArchived =
    department.archivedMemberCount > 0 || department.archivedProjectCount > 0;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="w-[460px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-32px)] overflow-y-auto p-0 flex flex-col"
        showClose={!pending}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <div className="px-6 pt-5 pb-4 border-b border-ink-150">
          <DialogTitle className="pr-6 break-words">
            确认删除空部门「{department.name}」？
          </DialogTitle>
          <DialogDescription>
            该部门当前无活跃成员与活跃历史项目，删除后不可恢复。
          </DialogDescription>
        </div>

        <div className="px-6 py-4 space-y-3">
          {hasArchived ? (
            <div className="rounded-[var(--radius-md)] border border-ink-200 border-l-2 border-l-[color:var(--color-warning)] bg-ink-50 px-3.5 py-2.5 text-[12.5px] text-ink-700 leading-relaxed">
              该部门仍关联 <strong className="font-medium text-ink-900">{department.archivedMemberCount} 名已归档账号</strong>与{" "}
              <strong className="font-medium text-ink-900">{department.archivedProjectCount} 个已归档项目</strong>
              ；确认删除后将自动解绑为「未归属」，同时清理挂在该部门上的额外可见授权。
            </div>
          ) : (
            <p className="text-[12.5px] text-ink-600 leading-relaxed">
              删除后将同步清理挂在该部门上的额外可见授权；若相关成员不再有其他额外可见部门，其范围将自动回退为「仅本部门」。
            </p>
          )}
          <AccountNotice error>{error}</AccountNotice>
        </div>

        <div className="flex justify-end gap-2 px-6 py-3.5 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
          <Button variant="ghost" disabled={pending} onClick={close}>
            取消
          </Button>
          <Button variant="danger" disabled={pending} onClick={confirmDelete}>
            {pending ? "删除中…" : "确认删除"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
