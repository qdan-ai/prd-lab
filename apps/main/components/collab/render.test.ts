/**
 * 协同项目网页的 SSR 渲染：审核入口只给创建者、修订挂原卡下、访客不显示提交记录、?version= 直达与回列表。
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ swr: new Map<string, unknown>() }));
vi.mock("swr", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: (key: string | null) => ({ data: key ? h.swr.get(key) : undefined, error: undefined, isLoading: false, mutate: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/projects/p1",
}));

import { CollabProjectHeader, CollabProjectView, VersionCardFlow } from "./project-view";
import { CollabShareView } from "./share-view";
import { ADMIN, card, group, MEMBER, OWNER } from "./test-fixtures";
import type { CollabProject, CollabVisitorVersionCard, VisitorVersionListResponse } from "./types";
import type { Viewer } from "./view-model";

const noop = () => {};
const handlers = {
  onView: noop,
  onCommits: noop,
  onSubmit: noop,
  onReview: noop,
  onWithdraw: noop,
  onAbandon: noop,
  onResume: noop,
  onAddRevision: noop,
  onEdit: noop,
  onCopyAgent: noop,
};
const viewers: Record<string, Viewer> = {
  creator: { userId: OWNER, isCreator: true, isMember: true },
  admin: { userId: ADMIN, isCreator: false, isMember: true },
  member: { userId: MEMBER, isCreator: false, isMember: true },
  outsider: { userId: "u-out", isCreator: false, isMember: false },
};

function flow(groups: ReturnType<typeof group>[], viewer: Viewer) {
  return renderToStaticMarkup(
    createElement(VersionCardFlow, { groups, showAbandoned: false, viewer, repoReady: true, busyId: null, ...handlers }),
  );
}

describe("站内卡片流", () => {
  const pending = card({ id: "pend", number: "V2.0", state: "pending", author: { id: MEMBER, name: "小林" }, commitCount: 3 });
  const final = card({ id: "fin", number: "V1.3", state: "final", finalizedAt: "2026-11-20T00:00:00Z", author: { id: OWNER, name: "老王" } });
  const rev = card({ id: "rev", number: "V1.3.1", kind: "revision", seriesId: "fin", sourceFinalId: "fin", onMaintenance: true });

  it.each(["creator", "admin", "member", "outsider"])("审核入口只给项目创建者：%s", (who) => {
    const html = flow([group(pending)], viewers[who]!);
    expect(html.includes("collab-card-review")).toBe(who === "creator");
    expect(html).toContain("待审核");
  });

  it("修订卡挂在原卡下方并显示来源；提交记录入口带计数", () => {
    const html = flow([group(pending), group(final, [rev])], viewers.member!);
    const order = ["pend", "fin", "rev"].map((id) => html.indexOf(`data-version-id="${id}"`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("collab-revision-indent");
    expect(html).toContain("基于 V1.3 订正，不随新版更新");
    expect(html).toContain("collab-card-commits");
    expect(html).toMatch(/提交记录 · <span[^>]*>3<\/span>/);
    // 系列当前定稿是 V1.3：成员可在其上新增修订
    expect(html).toContain("collab-card-add-revision");
  });

  it("定稿处理中：显示「定稿处理中」，没有审核入口；无内容时「等待首次上传」置灰", () => {
    const html = flow([group(card({ state: "finalizing" })), group(card({ hasContent: false }))], viewers.creator!);
    expect(html).toContain("定稿处理中");
    expect(html).not.toContain("collab-card-review");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>等待首次上传<\/button>/);
  });

  it("编辑在「⋯」里；描述为空且可编辑时卡上给「补充描述」：member 只对自己的草稿，创建者、管理员对所有草稿", () => {
    const mine = flow([group(card({ author: { id: MEMBER, name: "小林" } }))], viewers.member!);
    expect(mine).toContain("collab-card-menu");
    expect(mine).not.toContain("collab-card-edit"); // 菜单项只在展开时渲染
    expect(mine).toContain("collab-card-fill-description");
    const others = flow([group(card({ author: { id: ADMIN, name: "老李" } }))], viewers.member!);
    expect(others).not.toContain("collab-card-fill-description");
    expect(others).toContain("描述待补充");
    const pendingMine = flow([group(card({ state: "pending", author: { id: MEMBER, name: "小林" } }))], viewers.member!);
    expect(pendingMine).not.toContain("collab-card-fill-description");
    expect(flow([group(card({ author: { id: MEMBER, name: "小林" } }))], viewers.creator!)).toContain("collab-card-fill-description");
    expect(flow([group(card({ author: { id: MEMBER, name: "小林" } }))], { ...viewers.admin!, isAdmin: true })).toContain("collab-card-fill-description");
  });

  it("描述标签：三种 kind 与「优化：」这类自定义前缀都显示成标签，没有前缀的用圆点", () => {
    const html = flow(
      [group(card({ description: [{ kind: "新增", text: "签到" }, { text: "优化：起飞" }, { text: "普通一条" }] }))],
      viewers.member!,
    );
    expect(html.match(/data-testid="collab-description-tag"/g)).toHaveLength(2);
    expect(html).toMatch(/collab-description-tag">优化<\/span><span class="min-w-0">起飞<\/span>/);
    expect(html).toContain(">普通一条<");
  });

  it("草稿卡显示最近一次退回原因与落后提示", () => {
    const html = flow([group(card({ lastReason: "缺登录页", behindTarget: true }))], viewers.member!);
    expect(html).toContain("上次未通过：缺登录页");
    expect(html).toContain("正式内容已更新");
  });
});

describe("项目顶部", () => {
  const info = (over: Partial<CollabProject> = {}): CollabProject => ({
    id: "p1",
    name: "商城",
    visibility: "team",
    ownerId: OWNER,
    myRole: "member",
    repoStatus: "ready",
    official: { versionId: "fin", number: "V1.3", name: "登录", finalizedAt: "2026-11-20T00:00:00Z", commitOid: "b".repeat(40) },
    gitUrl: "http://h/git/p1.git",
    systemVersionId: "sys",
    createdAt: "2026-11-01T00:00:00Z",
    ...over,
  });
  const render = (i: CollabProject | null, canShare: boolean) =>
    renderToStaticMarkup(
      createElement(CollabProjectHeader, {
        project: { id: "p1", name: "商城", visibility: "team" },
        info: i,
        groups: [],
        canDelete: false,
        canChangeVisibility: false,
        canShare,
        onNewVersion: noop,
        onShare: noop,
        onVisibility: noop,
        onDelete: noop,
      }),
    );

  it("成员：正式内容、新建版本、「复制」菜单（拉取命令与给 Agent 的说明）、成员入口；无分享", () => {
    const html = render(info(), false);
    expect(html).toContain("正式内容：");
    expect(html).toContain("V1.3");
    for (const id of ["collab-new-version", "collab-copy-menu", "collab-members-link"]) expect(html).toContain(id);
    expect(html).not.toContain("collab-share-button");
    expect(html).toContain("协同项目");
  });

  it("team 非成员：只能看，没有新建、拉取与成员入口；还没有正式内容时如实显示", () => {
    const html = render(info({ myRole: null, gitUrl: null, official: null }), false);
    expect(html).toContain("还没有正式内容");
    for (const id of ["collab-new-version", "collab-copy-menu", "collab-members-link"]) expect(html).not.toContain(id);
  });

  it("P-7 窄屏：操作区可整体换行，不固定宽度", () => {
    const html = render(info({ myRole: "lead" }), true);
    const m = /<div class="([^"]*)" data-testid="collab-project-actions"/.exec(html);
    expect(m?.[1]).toContain("flex-wrap");
    expect(m?.[1]).toContain("min-w-0");
    expect(m?.[1]).not.toContain("shrink-0");
    // 页面主体占满可用宽度（父级是 flex 列，否则 mx-auto 会让宽度随内容撑开）
    const page = renderToStaticMarkup(
      createElement(CollabProjectView, {
        project: { id: "p1", name: "商城", visibility: "team" },
        currentUserId: OWNER,
        systemVersionId: "sys",
        canDelete: true,
        canChangeVisibility: true,
      }),
    );
    expect(page).toMatch(/<main class="w-full max-w-\[880px\][^"]*" data-testid="collab-project-page"/);
  });

  it("lead/admin 有分享；初始化失败提示可重试", () => {
    expect(render(info({ myRole: "admin" }), true)).toContain("collab-share-button");
    const failed = render(info({ myRole: "lead", repoStatus: "failed" }), true);
    expect(failed).toContain("初始化失败，可重试或删除");
    expect(failed).not.toContain("collab-new-version");
  });
});

describe("访客页（分享链接）", () => {
  const SHARE = "share1";
  const visitor = (over: Partial<CollabVisitorVersionCard>): CollabVisitorVersionCard => {
    const { author: _a, commitCount: _c, behindTarget: _b, lastReason: _l, rev: _r, projectId: _p, branch: _br, ...rest } = card(over);
    return rest;
  };
  const list: VisitorVersionListResponse = {
    contractVersion: 1,
    project: { name: "商城" },
    versions: [
      { ...visitor({ id: "11111111-1111-4111-8111-111111111111", number: "V2.0", state: "pending" }), revisions: [] },
      {
        ...visitor({ id: "22222222-2222-4222-8222-222222222222", number: "V1.3", state: "final", finalizedAt: "2026-11-20T00:00:00Z" }),
        revisions: [
          visitor({
            id: "33333333-3333-4333-8333-333333333333",
            number: "V1.3.1",
            kind: "revision",
            sourceFinalId: "22222222-2222-4222-8222-222222222222",
          }),
        ],
      },
    ],
  };
  beforeEach(() => {
    h.swr.clear();
    h.swr.set(`/share/${SHARE}/api/collab/versions`, list);
  });
  const render = (versionParam: string | null) =>
    renderToStaticMarkup(createElement(CollabShareView, { shareId: SHARE, projectName: "商城", versionParam }));

  it("默认版本列表：含草稿、待审核标签；不显示提交记录、作者、退回原因与操作", () => {
    const html = render(null);
    expect(html).toContain("collab-share-versions");
    expect(html).toContain("待审核");
    expect(html).toContain("定稿");
    expect(html).toContain("修订自 V1.3");
    for (const id of ["collab-card-commits", "提交记录", "collab-card-author", "collab-card-reason", "collab-card-review", "collab-card-submit"]) {
      expect(html).not.toContain(id);
    }
    expect(html).toContain(`href="/share/${SHARE}?version=22222222-2222-4222-8222-222222222222"`);
    expect(html).not.toContain("collab-share-back");
  });

  it("?version= 直达该版本：文件与 Demo，页头「返回版本列表」", () => {
    const html = render("33333333-3333-4333-8333-333333333333");
    expect(html).toContain("collab-share-version");
    expect(html).toContain("V1.3.1");
    expect(html).toContain("打开 Demo");
    expect(html).toContain("返回版本列表");
    expect(html).toContain(`href="/share/${SHARE}"`);
    expect(html).not.toContain("collab-share-versions");
  });

  it("无效版本参数不渲染任何版本内容（随后回到列表）", () => {
    const html = render("44444444-4444-4444-8444-444444444444");
    expect(html).not.toContain("collab-share-version");
    expect(html).not.toContain("collab-share-versions");
    expect(html).not.toContain("collab-share-back");
  });
});
