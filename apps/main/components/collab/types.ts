/**
 * 协同项目网页用到的接口形状：一律引用 core 契约（`packages/core/src/collab/api-contract.ts`），仅类型，不进客户端包。
 */
export type {
  ActionResponse,
  AgentPromptResponse,
  CollabMember,
  CollabProject,
  CollabRole,
  CollabVersionCard,
  CollabVersionState,
  CollabVisitorVersionCard,
  CommitRecord,
  CommitsResponse,
  DescriptionItem,
  DiffApiResponse,
  DiffEntry,
  IndexReport,
  MembersResponse,
  PreviewLinkResponse,
  ProjectResponse,
  TreeApiResponse,
  TreeEntry,
  VersionDetailResponse,
  VersionListResponse,
  VisitorVersionListResponse,
} from "@prd-lab/core";
