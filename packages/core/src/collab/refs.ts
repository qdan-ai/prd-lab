/**
 * 协同项目的 Git 引用命名（设计 T2）。所有组件（git-gateway、主站、预览站、CLI）只经这里拼引用名。
 *
 * | 引用                            | 写入方                         |
 * |---------------------------------|--------------------------------|
 * | refs/heads/main                 | 平台（初始化、定稿事务）        |
 * | refs/heads/maint/<系列ID>       | 平台定稿事务（首次在事务中创建） |
 * | refs/tags/release/<编号>        | 平台定稿事务（附注标签，不改不删）|
 * | refs/heads/versions/<版本ID>    | 平台建版本时创建；之后版本作者推送 |
 */

export const MAIN_REF = "refs/heads/main";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(s: string): boolean {
  return UUID_RE.test(s);
}

export function versionBranchRef(versionId: string): string {
  if (!isUuid(versionId)) throw new Error("versionId must be a lowercase UUID");
  return `refs/heads/versions/${versionId}`;
}

export function maintRef(seriesId: string): string {
  if (!isUuid(seriesId)) throw new Error("seriesId must be a lowercase UUID");
  return `refs/heads/maint/${seriesId}`;
}

/** 编号须已通过 normalizeVersionNumber 校验。 */
export function releaseTagName(number: string): string {
  return `release/${number}`;
}

export function releaseTagRef(number: string): string {
  return `refs/tags/${releaseTagName(number)}`;
}

export type ParsedRef =
  | { kind: "main" }
  | { kind: "maint"; seriesId: string }
  | { kind: "version"; versionId: string }
  | { kind: "release"; number: string }
  | { kind: "other" };

/** 推送检查用：把完整引用名归类，未知或格式不对的一律 other（钩子据此拒绝）。 */
export function parseCollabRef(ref: string): ParsedRef {
  if (ref === MAIN_REF) return { kind: "main" };
  let m = /^refs\/heads\/maint\/([^/]+)$/.exec(ref);
  if (m && isUuid(m[1]!)) return { kind: "maint", seriesId: m[1]! };
  m = /^refs\/heads\/versions\/([^/]+)$/.exec(ref);
  if (m && isUuid(m[1]!)) return { kind: "version", versionId: m[1]! };
  m = /^refs\/tags\/release\/(.+)$/.exec(ref);
  if (m) return { kind: "release", number: m[1]! };
  return { kind: "other" };
}

/** 40 位小写十六进制提交号（首期只支持 sha1 仓库）。 */
export const OID_RE = /^[0-9a-f]{40}$/;
export const ZERO_OID = "0000000000000000000000000000000000000000";
