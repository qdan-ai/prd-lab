"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useModalStack } from "@/components/modal-stack";
import { accountsApi, collabApi, projectsApi, versionsApi } from "@/lib/api-client";
import { collabErrorText, createdProjectNotice } from "@/components/collab/view-model";
import { useCreateDialogStore } from "./use-create-dialog-store";

/**
 * S17：通用「新建」聚焦弹窗。
 *   - mode==="project"：项目名 + 可见性（默认团队）→ 建项目 → 跳 /projects/{pid}（落地页空状态）
 *   - mode==="version"：方案名 → 建方案 → 跳 /projects/{pid}/versions/{vid}
 * 全局挂一份即可（订阅 useCreateDialogStore）。
 * collabEnabled（服务端组件按功能开关传入）：新建项目时多一个「项目类型：普通 / 协同」选项；关闭时与原来完全一样。
 */
export function CreateDialog({
  collabEnabled = false,
  userDepartmentId,
}: {
  collabEnabled?: boolean;
  userDepartmentId?: string | null;
}) {
  const mode = useCreateDialogStore((s) => s.mode);
  const projectId = useCreateDialogStore((s) => s.projectId);
  const projectName = useCreateDialogStore((s) => s.projectName);
  const close = useCreateDialogStore((s) => s.close);

  const router = useRouter();
  const open = mode !== "none";
  const isProject = mode === "project";

  const { data: me } = useSWR(
    open && isProject ? "/api/v1/me" : null,
    accountsApi.me,
    { shouldRetryOnError: false },
  );
  const isUnassigned =
    me !== undefined ? me.department === null : userDepartmentId === null;

  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<"private" | "team">("team");
  const [pending, setPending] = useState(false);
  const [projectKind, setProjectKind] = useState<"upload" | "collab">("upload");
  // 协同项目建库幂等键：同一次打开内重试用同一个
  const [requestId, setRequestId] = useState("");

  // 每次打开重置字段
  useEffect(() => {
    if (open) {
      setName("");
      setVisibility("team");
      setPending(false);
      setProjectKind("upload");
      setRequestId(typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `req-${Date.now()}`);
    }
  }, [open, mode]);

  useModalStack(open, () => {
    close();
    return true;
  });

  const trimmed = name.trim();
  const canSubmit = !pending && trimmed.length > 0;

  async function submit() {
    if (!canSubmit) return;
    setPending(true);
    try {
      if (mode === "project" && collabEnabled && projectKind === "collab") {
        const { project } = await collabApi.createProject({ name: trimmed, visibility, requestId }).catch((e: unknown) => {
          // collabApi 不自动提示：这里按协同错误码翻译
          toast.error(collabErrorText(e));
          throw e;
        });
        const url = `/projects/${project.id}`;
        // 仓库初始化失败时不报成功：项目页自会显示失败条与重试入口（验收 P-8）
        const notice = createdProjectNotice(project.repoStatus);
        if (notice) toast.success(notice);
        close();
        router.push(url);
      } else if (mode === "project") {
        const { project } = await projectsApi.create({ name: trimmed, visibility });
        const url = `/projects/${project.id}`;
        router.prefetch(url);
        toast.success("项目已创建");
        close();
        router.push(url);
      } else if (mode === "version" && projectId) {
        const version = await versionsApi.create(projectId, { name: trimmed });
        const url = `/projects/${projectId}/versions/${version.id}`;
        router.prefetch(url);
        toast.success(`方案「${trimmed}」已建`);
        close();
        router.push(url);
      }
    } catch {
      // toast 已在 apiFetch 里弹；保持窗口让用户修正
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent
        className="w-[480px] max-w-[calc(100vw-32px)] p-0 flex flex-col"
        onEscapeKeyDown={(e) => e.preventDefault() /* 交给 ModalStackProvider */}
      >
        <div className="px-6 pt-6 pb-5 border-b border-ink-150">
          <DialogTitle className="text-[16px]">
            {isProject ? "新建项目" : `在「${projectName ?? ""}」下新建方案`}
          </DialogTitle>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="px-6 py-5 space-y-4"
        >
          <label className="block text-sm">
            <div className="text-[12px] text-ink-700 font-medium mb-1.5">
              {isProject ? "项目名称" : "方案名称"}
            </div>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isProject ? "如：AI 投顾" : "如：AI 选好股 4.0"}
              maxLength={isProject ? 128 : 64}
              required
              data-testid="create-dialog-input"
            />
          </label>

          {isProject && collabEnabled ? (
            <fieldset data-testid="create-dialog-kind">
              <legend className="text-[12px] text-ink-700 font-medium mb-1.5">项目类型</legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  { v: "upload", title: "普通项目", desc: "上传方案包快速预览与分享" },
                  { v: "collab", title: "协同项目", desc: "多人并行迭代，审核后定稿" },
                ].map((opt) => {
                  const selected = projectKind === opt.v;
                  return (
                    <label
                      key={opt.v}
                      className={`flex items-start gap-2 rounded-[var(--radius-md)] border p-2.5 cursor-pointer transition-colors ${
                        selected
                          ? "border-ink-900 bg-ink-50"
                          : "border-ink-200 bg-white hover:border-ink-300"
                      }`}
                    >
                      <input
                        type="radio"
                        name="project-kind"
                        value={opt.v}
                        checked={selected}
                        onChange={() => setProjectKind(opt.v as "upload" | "collab")}
                        data-testid={`create-dialog-kind-${opt.v}`}
                        className="mt-0.5 accent-ink-900"
                      />
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium text-ink-900 leading-tight">
                          {opt.title}
                        </span>
                        <span className="block text-[11.5px] text-ink-500 mt-0.5 leading-snug">
                          {opt.desc}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : null}

          {isProject ? (
            <fieldset>
              <legend className="text-[12px] text-ink-700 font-medium mb-1.5">可见性</legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  { v: "private", title: "私有", desc: "仅我与显式协作成员可见" },
                  { v: "team", title: "团队可见", desc: "同部门及授权负责人/管理员可见" },
                ].map((opt) => {
                  const selected = visibility === opt.v;
                  return (
                    <label
                      key={opt.v}
                      className={`flex items-start gap-2 rounded-[var(--radius-md)] border p-2.5 cursor-pointer transition-colors ${
                        selected
                          ? "border-ink-900 bg-ink-50"
                          : "border-ink-200 bg-white hover:border-ink-300"
                      }`}
                    >
                      <input
                        type="radio"
                        name="visibility"
                        value={opt.v}
                        checked={selected}
                        onChange={() => setVisibility(opt.v as "private" | "team")}
                        className="mt-0.5 accent-ink-900"
                      />
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium text-ink-900 leading-tight">
                          {opt.title}
                        </span>
                        <span className="block text-[11.5px] text-ink-500 mt-0.5 leading-snug">
                          {opt.desc}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {visibility === "team" && isUnassigned ? (
                <p
                  className="mt-2.5 flex items-start gap-2 px-3 py-2 rounded-[var(--radius-md)] bg-ink-50 border border-ink-200 border-l-2 border-l-[color:var(--color-warning)] text-[12px] text-ink-600 leading-relaxed"
                  data-testid="create-dialog-unassigned-hint"
                >
                  <span
                    aria-hidden
                    className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[color:var(--color-warning)] shrink-0"
                  />
                  <span>
                    你当前为未归属，创建后同部门同事暂不可见，管理员为你分配部门时可一并归入
                  </span>
                </p>
              ) : null}
            </fieldset>
          ) : null}
        </form>

        <div className="flex justify-end gap-2 px-6 py-4 border-t border-ink-150 bg-ink-50/40 rounded-b-[var(--radius-lg)]">
          <Button variant="ghost" size="md" onClick={close} disabled={pending}>
            取消
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={submit}
            disabled={!canSubmit}
            data-testid="create-dialog-submit"
            className="min-w-[88px]"
          >
            {pending ? "创建中..." : "创建"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
