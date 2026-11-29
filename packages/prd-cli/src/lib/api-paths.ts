/**
 * REST API 路径常量集中。
 * 改 URL 时只动这里，子命令文件不直接拼字符串。
 */

export const API = {
  me: "/api/v1/me",
  projects: "/api/v1/projects",
  projectsSwitcher: "/api/v1/projects?view=switcher",
  /** 新版 CLI 的项目列表：带 include=collab，协同项目一并列出（旧项目条目不变，设计 D13） */
  projectsSwitcherWithCollab: "/api/v1/projects?view=switcher&include=collab",
  project: (pid: string) => `/api/v1/projects/${pid}`,
  projectVersions: (pid: string) => `/api/v1/projects/${pid}/versions`,
  version: (vid: string) => `/api/v1/versions/${vid}`,
  versionSnapshots: (vid: string) => `/api/v1/versions/${vid}/snapshots`,
  snapshot: (sid: string) => `/api/v1/snapshots/${sid}`,
  versionShares: (vid: string) => `/api/v1/versions/${vid}/shares`,
  share: (shareId: string) => `/api/v1/shares/${shareId}`,
} as const;
