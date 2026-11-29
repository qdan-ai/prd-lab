/**
 * 协同项目功能开关（设计 D13）。生产默认关闭：关闭时新入口一律 404、不能创建协同项目，
 * 旧代码里为 collab 加的分支也就不会被触发。只认 "1" / "true"，其余一律视为关闭。
 */
export function isCollabEnabled(): boolean {
  const v = process.env.COLLAB_ENABLED;
  return v === "1" || v === "true";
}

/** 旧接口与老版本客户端碰到协同项目时给出的统一提示。 */
export const COLLAB_REQUIRES_NEW_CLIENT_MESSAGE = "协同项目需要新版 prd CLI 或网页操作，请重新安装 prd CLI 后再试";
