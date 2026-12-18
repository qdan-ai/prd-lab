import { mutate as swrMutate } from "swr";
import { toast } from "sonner";

export type ApiError = {
  error_code: string;
  /**
   * D12 错误契约（upload-renderer-selector sprint）：
   *   - 顶层 error_code 是大类（如 validation_error / not_owner / not_found）
   *   - validation_error 下 message 承担 subcode 角色（如 unknown_renderer / renderer_requirements_unmet）
   *   - 前端按"先 subcode 后 error_code"两层映射，避免可读错误信息退化为通用「校验失败」
   */
  message?: string;
  details?: Record<string, unknown>;
};

/**
 * fetch wrapper：JSON 序列化、错误码标准化、自动 toast。
 * @throws ApiError - 网络错误或 HTTP 非 2xx
 */
export async function apiFetch<T>(
  input: string,
  init: RequestInit = {},
  { silent }: { silent?: boolean } = {},
): Promise<T> {
  const isFormData = init.body instanceof FormData;
  const response = await fetch(input, {
    ...init,
    headers: {
      ...(isFormData ? {} : { "Content-Type": "application/json" }),
      ...(init.headers ?? {}),
    },
  });

  if (!response.ok) {
    let body: ApiError | null = null;
    try {
      body = (await response.json()) as ApiError;
    } catch {
      // 非 JSON 错误（dev server 编译异常返回 HTML 错误页 / 网关 502 等）
    }
    const error: ApiError = body ?? {
      error_code: "network_error",
      message: `HTTP ${response.status} ${response.statusText || ""}`.trim(),
    };
    if (!silent) {
      toast.error(toastMessageForError(error), {
        description: body ? undefined : error.message,
      });
    }
    throw error;
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const ERROR_TOAST_LABELS: Record<string, string> = {
  unauthorized: "请先登入",
  not_owner: "需要项目所有者权限",
  not_found: "对象不存在",
  name_conflict: "同名已存在",
  validation_error: "提交内容有误",
  snapshot_archived: "目标快照已被删除",
  snapshot_is_current: "无法删除当前快照",
  version_locked: "操作冲突，已为你刷新最新状态",
  share_already_exists: "该方案已有分享链接，请先撤销旧链接",
  share_not_found: "分享链接不存在",
  share_revoked: "分享链接已撤销",
  rate_limited: "失败次数过多，请 15 分钟后重试",
  content_duplicate: "内容与既有快照一致",
  version_label_conflict: "版本号已被占用",
  network_error: "网络错误，请重试",
  personal_password_required: "请先在个人资料中设置个人密码，再创建 Token",
};

function toastMessageForError(error: ApiError): string {
  return ERROR_TOAST_LABELS[error.error_code] ?? error.message ?? "操作失败";
}

/**
 * mutation 后批量 invalidate SWR cache。
 * 按 docs/09-data-flow.md "mutate cache key 清单" 调用。
 */
export function mutateKeys(keys: string[]): void {
  for (const key of keys) {
    swrMutate(key);
  }
}

// ---- API client 简易封装（按 docs/09 onSuccess 自动 mutate） ----

export const projectsApi = {
  list: () => apiFetch<unknown[]>("/api/v1/projects"),

  switcherView: () => apiFetch<SwitcherProject[]>("/api/v1/projects?view=switcher"),

  create: async (body: { name: string; visibility?: "private" | "team" }) => {
    const result = await apiFetch<{ project: ProjectRow }>(
      "/api/v1/projects",
      { method: "POST", body: JSON.stringify(body) },
    );
    mutateKeys(["/api/v1/projects?view=switcher", "/api/v1/projects"]);
    return result;
  },

  rename: async (pid: string, body: { name?: string; visibility?: "private" | "team" }) => {
    const result = await apiFetch<ProjectRow>(`/api/v1/projects/${pid}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    mutateKeys(["/api/v1/projects?view=switcher", "/api/v1/projects", `/api/v1/projects/${pid}`]);
    return result;
  },

  archive: async (pid: string) => {
    await apiFetch<void>(`/api/v1/projects/${pid}`, { method: "DELETE" });
    mutateKeys(["/api/v1/projects?view=switcher", "/api/v1/projects"]);
  },
};

export const versionsApi = {
  listByProject: (pid: string) =>
    apiFetch<VersionRow[]>(`/api/v1/projects/${pid}/versions`),

  create: async (pid: string, body: { name: string }) => {
    const result = await apiFetch<VersionRow>(`/api/v1/projects/${pid}/versions`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    mutateKeys(["/api/v1/projects?view=switcher", `/api/v1/projects/${pid}/versions`]);
    return result;
  },

  get: (vid: string) => apiFetch<VersionRow>(`/api/v1/versions/${vid}`),

  rename: async (vid: string, body: { name: string }) => {
    const result = await apiFetch<VersionRow>(`/api/v1/versions/${vid}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    mutateKeys([`/api/v1/versions/${vid}`, "/api/v1/projects?view=switcher"]);
    return result;
  },

  archive: async (vid: string, pid: string) => {
    await apiFetch<void>(`/api/v1/versions/${vid}`, { method: "DELETE" });
    mutateKeys([
      "/api/v1/projects?view=switcher",
      `/api/v1/projects/${pid}/versions`,
    ]);
  },
};

export const snapshotsApi = {
  list: (vid: string) =>
    apiFetch<SnapshotRow[]>(`/api/v1/versions/${vid}/snapshots`),

  upload: async (
    vid: string,
    body: {
      file: File;
      changeNote: string;
      versionLabel?: string;
      forceNew?: boolean;
      renderer?: string;
    },
    opts?: { idempotencyKey?: string; silent?: boolean },
  ) => {
    const fd = new FormData();
    // text fields 放在 file 之前，避免 multipart 流式解析对大 binary 后字段的潜在丢失
    fd.set("change_note", body.changeNote);
    if (body.versionLabel && body.versionLabel.trim()) {
      fd.set("version_label", body.versionLabel.trim());
    }
    if (body.forceNew) fd.set("force_new", "true");
    if (body.renderer && body.renderer.trim()) {
      fd.set("renderer", body.renderer.trim());
    }
    fd.set("file", body.file);
    const headers: Record<string, string> = {};
    if (opts?.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
    const result = await apiFetch<{
      snapshot: SnapshotInsertRow;
      matchedArchived: { seqNo: number; deletedAt: string } | null;
      duplicateOfActive?: boolean;
    }>(
      `/api/v1/versions/${vid}/snapshots`,
      { method: "POST", body: fd, headers },
      { silent: opts?.silent },
    );
    mutateKeys([
      `/api/v1/versions/${vid}/snapshots`,
      `/api/v1/versions/${vid}`,
      "/api/v1/projects?view=switcher",
    ]);
    return result;
  },

  rename: async (
    sid: string,
    vid: string,
    body: { change_note?: string; version_label?: string | null },
  ) => {
    const result = await apiFetch<SnapshotInsertRow>(`/api/v1/snapshots/${sid}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    mutateKeys([`/api/v1/versions/${vid}/snapshots`]);
    return result;
  },

  archive: async (sid: string, vid: string) => {
    await apiFetch<void>(`/api/v1/snapshots/${sid}`, { method: "DELETE" });
    mutateKeys([
      `/api/v1/versions/${vid}/snapshots`,
      `/api/v1/versions/${vid}`,
      "/api/v1/projects?view=switcher",
    ]);
  },

  refreshPreviewToken: (sid: string) =>
    apiFetch<{ token: string; expiresIn: number }>(
      `/api/v1/snapshots/${sid}/preview-token`,
      { method: "POST" },
    ),
};

// ---- G-canvas 仓库项目 ----

export const reposApi = {
  /** 「在查看器中打开」：签短期交接令牌，返回预览站查看器入口地址。 */
  previewToken: (pid: string) =>
    apiFetch<{ token: string; expiresIn: number; url: string }>(`/api/v1/repos/${pid}/preview-token`, {
      method: "POST",
    }),
};

// ---- 协同项目（/api/collab/v1，设计 T5） ----
// 一律 silent：协同错误码由调用方用 components/collab/view-model 的 collabErrorText 翻译后提示。

export const COLLAB_API = "/api/collab/v1";

export const collabKeys = {
  project: (pid: string) => `${COLLAB_API}/projects/${pid}`,
  versions: (pid: string, includeAbandoned = false) =>
    `${COLLAB_API}/projects/${pid}/versions${includeAbandoned ? "?includeAbandoned=1" : ""}`,
  version: (vid: string) => `${COLLAB_API}/versions/${vid}`,
  commits: (vid: string) => `${COLLAB_API}/versions/${vid}/commits`,
  diff: (vid: string) => `${COLLAB_API}/versions/${vid}/diff`,
  members: (pid: string) => `${COLLAB_API}/projects/${pid}/members`,
};

/** 项目详情 + 版本列表（含 ?includeAbandoned=1 变体）+ 工作台与 Switcher 列表 */
export function mutateCollabProject(pid: string): void {
  const prefix = `${COLLAB_API}/projects/${pid}`;
  void swrMutate((key) => typeof key === "string" && (key === prefix || key.startsWith(`${prefix}/versions`)));
  mutateKeys(["/api/v1/projects?view=switcher", "/api/v1/projects"]);
}

const collabFetch = <T>(url: string, init?: RequestInit) => apiFetch<T>(url, init, { silent: true });
const collabPost = <T>(url: string, body?: unknown) =>
  collabFetch<T>(url, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

export const collabApi = {
  createProject: async (body: { name: string; visibility: "private" | "team"; requestId: string }) => {
    const result = await collabPost<{ project: { id: string; repoStatus: "initializing" | "ready" | "failed" } }>(`${COLLAB_API}/projects`, body);
    mutateKeys(["/api/v1/projects?view=switcher", "/api/v1/projects"]);
    return result;
  },
  retryInit: async (pid: string) => {
    const result = await collabPost<unknown>(`${COLLAB_API}/projects/${pid}/init`);
    mutateCollabProject(pid);
    return result;
  },
  createVersion: async (
    pid: string,
    body: { name: string; number: string; goal?: string; description?: Array<{ kind?: "新增" | "调整" | "修复"; text: string }>; sourceFinalId?: string },
  ) => {
    const result = await collabPost<{ version: { id: string } }>(`${COLLAB_API}/projects/${pid}/versions`, body);
    mutateCollabProject(pid);
    return result;
  },
  /** 改名称、目标、描述（仅作者的草稿；编号不可改） */
  patchVersion: async (
    pid: string,
    vid: string,
    body: { name?: string; goal?: string; description?: Array<{ kind?: "新增" | "调整" | "修复"; text: string }>; expectedRev: number },
  ) => {
    try {
      return await collabFetch<unknown>(`${COLLAB_API}/versions/${vid}`, { method: "PATCH", body: JSON.stringify(body) });
    } finally {
      mutateCollabProject(pid);
      void swrMutate(collabKeys.version(vid));
    }
  },
  /** 动作：submit / withdraw / approve / return / abandon / resume；body 见 api-contract */
  action: async <T>(pid: string, vid: string, action: "submit" | "withdraw" | "approve" | "return" | "abandon" | "resume", body: unknown) => {
    try {
      return await collabPost<T>(`${COLLAB_API}/versions/${vid}/${action}`, body);
    } finally {
      // 成功或失败（例如定稿失败已退回草稿、状态已变）都刷新卡片
      mutateCollabProject(pid);
      void swrMutate(collabKeys.version(vid));
    }
  },
  previewLink: (vid: string, path = "") =>
    collabPost<{ url: string; expiresAt: string }>(`${COLLAB_API}/versions/${vid}/preview-link`, path ? { path } : {}),
  agentPrompt: (vid: string) => collabFetch<{ prompt: string; gitUrl: string | null }>(`${COLLAB_API}/versions/${vid}/agent-prompt`),
  addMember: (pid: string, body: { name: string; role: "admin" | "member" }) =>
    collabPost<unknown>(collabKeys.members(pid), body),
  updateMember: (pid: string, uid: string, role: "admin" | "member") =>
    collabFetch<unknown>(`${collabKeys.members(pid)}/${uid}`, { method: "PATCH", body: JSON.stringify({ role }) }),
  removeMember: (pid: string, uid: string) => collabFetch<unknown>(`${collabKeys.members(pid)}/${uid}`, { method: "DELETE" }),
};

/** 访客（分享链接）侧协同数据端点：/share/{shareId}/api/collab/**，凭分享会话 Cookie */
export const collabShareApi = {
  versionsKey: (shareId: string) => `/share/${shareId}/api/collab/versions`,
  treeKey: (shareId: string, vid: string, path: string) =>
    `/share/${shareId}/api/collab/versions/${vid}/tree${path ? `?path=${encodeURIComponent(path)}` : ""}`,
  previewLink: (shareId: string, vid: string, path = "") =>
    collabPost<{ url: string; expiresAt: string }>(
      `/share/${shareId}/api/collab/versions/${vid}/preview-link`,
      path ? { path } : {},
    ),
};

// ---- snapshot files API (S9) ----

export type SnapshotFileRow = {
  relPath: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
};

export const filesApi = {
  list: (sid: string) => apiFetch<{ files: SnapshotFileRow[] }>(`/api/v1/snapshots/${sid}/files`),
};

/** Renderer 注册表（upload-renderer-selector sprint）。UploadSnapshotModal 渲染 select 用。 */
export type RendererOption = {
  id: string;
  displayName: string;
  description: string;
};

export const renderersApi = {
  list: () => apiFetch<RendererOption[]>("/api/v1/renderers"),
};

/**
 * 分享链接 owner 侧 API（S19 起绑方案 version 级）。
 * onSuccess mutate：/api/v1/versions/${vid}/shares
 */
export const sharesApi = {
  getForVersion: (vid: string) =>
    apiFetch<{ share: ShareRow | null }>(`/api/v1/versions/${vid}/shares`),

  create: async (vid: string, body: { password?: string }) => {
    const result = await apiFetch<{ share: ShareRow }>(
      `/api/v1/versions/${vid}/shares`,
      { method: "POST", body: JSON.stringify(body) },
    );
    mutateKeys([`/api/v1/versions/${vid}/shares`]);
    return result;
  },

  update: async (
    shareId: string,
    vid: string,
    body: { action: "set"; password: string } | { action: "remove" },
  ) => {
    const result = await apiFetch<{ share: ShareRow }>(
      `/api/v1/shares/${shareId}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
    mutateKeys([`/api/v1/versions/${vid}/shares`]);
    return result;
  },

  revoke: async (shareId: string, vid: string) => {
    await apiFetch<void>(`/api/v1/shares/${shareId}`, { method: "DELETE" });
    mutateKeys([`/api/v1/versions/${vid}/shares`]);
  },
};

export type ShareRow = {
  shareId: string;
  createdAt: string;
  passwordVersion: number;
  hasPassword: boolean;
};

// ---- types ----

export type SnapshotRow = {
  id: string;
  seqNo: number;
  versionLabel: string | null;
  changeNote: string;
  uploaderName: string;
  uploaderType: "user" | "mcp" | "cli";
  createdAt: string;
  contentSha256: string;
  entryHtmlPath: string;
  fileCount: number;
  totalSizeBytes: number;
};

export type SnapshotInsertRow = {
  id: string;
  versionId: string;
  seqNo: number;
  versionLabel: string | null;
  changeNote: string;
  createdAt: string;
};

export type ProjectRow = {
  id: string;
  name: string;
  ownerId: string;
  visibility: "private" | "team";
  createdAt: string;
  archivedAt: string | null;
};

export type VersionRow = {
  id: string;
  projectId: string;
  name: string;
  seqNo: number;
  createdBy: string;
  createdAt: string;
  archivedAt: string | null;
};

export type SwitcherProject = {
  id: string;
  name: string;
  visibility: "private" | "team";
  ownedByMe: boolean;
  /** 创建者编辑能力，不包含站点管理员的单向可见性操作。 */
  canManage: boolean;
  /** 是否可切换到当前可见性的另一值，由服务端按当前项目判断。 */
  canChangeVisibility: boolean;
  /** repo = G-canvas 仓库项目：只有一个内置方案，不列方案、不能新建方案；collab = 协同项目（功能开关打开时才出现）：只给「进入项目」 */
  kind: "upload" | "repo" | "collab";
  versions: Array<{
    id: string;
    name: string;
    seqNo: number;
    activeCount: number;
    latestSnapshotSeq: number | null;
    latestSnapshot: {
      seqNo: number;
      versionLabel: string | null;
      uploaderName: string;
      createdAt: string;
      changeNote: string;
    } | null;
  }>;
};

// ---- Account UI: safe fields only; credential/session versions never enter client state. ----
export type TeamViewScope = "own_dept" | "custom" | "all";
export type DepartmentRef = { id: string; name: string };
export type DepartmentItem = {
  id: string;
  name: string;
  memberCount: number;
  projectCount: number;
  archivedMemberCount: number;
  archivedProjectCount: number;
};
export type AccountUser = {
  id: string; name: string; email: string | null; role: "admin" | "editor";
  createdAt: string; passwordMode: "shared" | "personal";
  department: DepartmentRef | null;
  teamViewScope: TeamViewScope;
  visibleDepartments: DepartmentRef[];
};
export type AdminAccountUser = AccountUser & {
  unassignedProjectCount: number;
  assignedProjectCount: number;
};
export type AccountProfile = AccountUser & { passwordChangedAt: string | null; authVia?: "session" | "api_token" };
export type AccountReauthentication = { authenticated: boolean; reauthRequired: boolean; reauthError?: { status: number; error_code: string; details?: Record<string, unknown> } };
export type RegistrationInput = { name: string; email: string; password: string; confirmPassword: string };
export type PasswordChangeInput = { currentPassword: string; newPassword: string; confirmPassword: string };
export type PasswordResetResult = { user: Pick<AccountUser, "id" | "name" | "email">; password: string; apiTokensRevoked: boolean };
export type SetUserDepartmentResult = { user: AdminAccountUser; migratedProjectCount: number };
export type SetUserTeamScopeResult = { user: AdminAccountUser };
export type SetUserRoleResult = { user: AdminAccountUser; unchanged: boolean };

const DEPARTMENT_MUTATION_KEYS = ["/api/v1/admin/users", "/api/v1/admin/departments", "/api/v1/me"];

export const accountsApi = {
  me: () => apiFetch<AccountProfile>("/api/v1/me", {}, { silent: true }),
  register: (body: RegistrationInput) => apiFetch<AccountReauthentication & { registered: true; user: AccountProfile }>(
    "/api/v1/auth/register", { method: "POST", body: JSON.stringify(body) }, { silent: true }),
  updateProfile: async (body: { name: string; email?: string }) => {
    const result = await apiFetch<AccountProfile>("/api/v1/me", { method: "PATCH", body: JSON.stringify(body) }, { silent: true });
    await swrMutate("/api/v1/me", result, { revalidate: false });
    mutateKeys(["/api/v1/admin/users"]);
    return result;
  },
  changePassword: async (body: PasswordChangeInput) => {
    const result = await apiFetch<AccountReauthentication & { passwordUpdated: true }>("/api/v1/me/password", { method: "POST", body: JSON.stringify(body) }, { silent: true });
    if (!result.reauthRequired) mutateKeys(["/api/v1/me"]);
    return result;
  },
  users: () => apiFetch<{ users: AdminAccountUser[] }>("/api/v1/admin/users", {}, { silent: true }),
  resetPassword: async (id: string, revokeApiTokens: boolean) => {
    const result = await apiFetch<PasswordResetResult>(`/api/v1/admin/users/${encodeURIComponent(id)}/reset-password`, { method: "POST", body: JSON.stringify({ revokeApiTokens }) }, { silent: true });
    mutateKeys(["/api/v1/admin/users"]);
    return result;
  },
  departments: () => apiFetch<{ departments: DepartmentItem[] }>("/api/v1/admin/departments", {}, { silent: true }),
  createDepartment: async (name: string) => {
    const result = await apiFetch<{ department: DepartmentItem }>("/api/v1/admin/departments", { method: "POST", body: JSON.stringify({ name }) }, { silent: true });
    mutateKeys(DEPARTMENT_MUTATION_KEYS);
    return result;
  },
  renameDepartment: async (id: string, name: string) => {
    const result = await apiFetch<{ department: DepartmentItem }>(`/api/v1/admin/departments/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }, { silent: true });
    mutateKeys(DEPARTMENT_MUTATION_KEYS);
    return result;
  },
  deleteDepartment: async (id: string) => {
    await apiFetch<void>(`/api/v1/admin/departments/${encodeURIComponent(id)}`, { method: "DELETE" }, { silent: true });
    mutateKeys(DEPARTMENT_MUTATION_KEYS);
  },
  setUserDepartment: async (uid: string, body: { departmentId: string | null; migrateUnassignedProjects?: boolean }) => {
    const result = await apiFetch<SetUserDepartmentResult>(
      `/api/v1/admin/users/${encodeURIComponent(uid)}/department`,
      { method: "PATCH", body: JSON.stringify(body) },
      { silent: true },
    );
    mutateKeys(DEPARTMENT_MUTATION_KEYS);
    return result;
  },
  setUserTeamScope: async (uid: string, body: { scope: TeamViewScope; departmentIds?: string[] }) => {
    const result = await apiFetch<SetUserTeamScopeResult>(
      `/api/v1/admin/users/${encodeURIComponent(uid)}/team-scope`,
      { method: "PATCH", body: JSON.stringify(body) },
      { silent: true },
    );
    mutateKeys(DEPARTMENT_MUTATION_KEYS);
    return result;
  },
  setUserRole: async (
    uid: string,
    body: { role: "admin" | "editor" },
    opts?: { skipAdminListMutate?: boolean },
  ) => {
    const result = await apiFetch<SetUserRoleResult>(
      `/api/v1/admin/users/${encodeURIComponent(uid)}/role`,
      { method: "PATCH", body: JSON.stringify(body) },
      { silent: true },
    );
    mutateKeys(
      opts?.skipAdminListMutate
        ? ["/api/v1/me", "/api/v1/projects?view=switcher"]
        : ["/api/v1/admin/users", "/api/v1/me", "/api/v1/projects?view=switcher"],
    );
    return result;
  },
};
