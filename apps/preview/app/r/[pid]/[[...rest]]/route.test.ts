/** /r/<pid>/… 的缓存口径：版本文件按 key 不可变，非 HTML 长期缓存；HTML、文件列表、错误一律 private, no-store。 */
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { issueRepoShareToken, issueRepoToken } from "@prd-lab/core";
import { fakeDb, type FakeDb } from "../../../../../../packages/core/src/testing/fake-db";

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  visibility: "team" as "team" | "private",
  currentShareId: null as string | null,
  lookupStatus: "ok" as "ok" | "not_found",
  canRead: true,
}));

vi.mock("@prd-lab/core", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  db: new Proxy({}, { get: (_t, p) => h.db.db[p] }),
  getObjectStream: async () => ({ stream: Readable.from([Buffer.from("data")]), contentLength: 4 }),
  canReadProject: async () => h.canRead,
}));
vi.mock("@prd-lab/core/repo", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadRepoProject: async (pid: string) => ({ id: pid, name: "项目", ownerId: "owner", visibility: h.visibility, versionId: "v-sys" }),
  lookupRepoKey: async () => h.lookupStatus === "ok" ? ({ status: "ok", snapshotId: "snap-1" }) : ({ status: "not_found" }),
  findSnapshotFile: async (_sid: string, path: string) =>
    path === "missing.png" ? null : { s3Key: "k", contentType: path.endsWith(".html") || path.startsWith("card-attachments/files/") ? "text/html; charset=utf-8" : "image/png" },
  listSnapshotFiles: async () => [],
  getRepoShare: async () =>
    h.currentShareId ? { shareId: h.currentShareId, hasPassword: false, passwordVersion: 1, createdAt: new Date() } : null,
  getRepoView: async () => ({ view: { versions: [], draft: null, online: { key: null } }, resolveInput: {} }),
  resolveRepoVersion: () => ({ key: null, notice: null }),
  buildRepoAgentPrompt: async (_repo: unknown, origin: string) =>
    h.currentShareId
      ? { status: "ok", shareId: h.currentShareId, hasPassword: false, version: null, prompt: `${origin}/share/${h.currentShareId}` }
      : { status: "no_share" },
}));
vi.mock("../../../../lib/gcanvas-viewer", () => ({ currentViewerBundle: () => null }));

import { GET } from "./route";

const PID = "repo-1";
const KEY = "a".repeat(16);

function get(rest: string[], token: string) {
  const request = new NextRequest(`http://preview.test/r/${PID}/${rest.join("/")}`, {
    headers: { cookie: `prd-repo-${PID}=${token}` },
  });
  return GET(request, { params: Promise.resolve({ pid: PID, rest }) });
}

const MAIN = "http://app.test";
const userToken = () => issueRepoToken({ repoId: PID, sessionUserId: "owner", origin: MAIN }, 600);
const shareToken = (shareId: string) => issueRepoShareToken({ repoId: PID, shareSessionId: `${shareId}:1`, origin: MAIN }, 600);

beforeEach(() => {
  process.env.HMAC_SECRET = "test-hmac-secret";
  h.visibility = "team";
  h.currentShareId = null;
  h.lookupStatus = "ok";
  h.canRead = true;
  h.db = fakeDb([[{ id: "v-sys" }]]);
});

describe("/r/ 缓存头", () => {
  it("版本里的图片：private, max-age=31536000, immutable", async () => {
    const res = await get(["v", KEY, "img", "a.png"], userToken());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
  });

  it("版本里的 HTML：private, no-store", async () => {
    const res = await get(["v", KEY, "page.html"], userToken());
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("文件列表：private, no-store", async () => {
    const res = await get(["files", KEY], userToken());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("文件不存在：private, no-store", async () => {
    const res = await get(["v", KEY, "missing.png"], userToken());
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("跨部门无权账户即使对 team 项目也返回 404 且 private, no-store", async () => {
    h.canRead = false;
    const res = await get(["v", KEY, "img", "a.png"], userToken());
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("/r/ 访客令牌", () => {
  it("私有项目的访客令牌照常读到版本文件", async () => {
    h.visibility = "private";
    const token = issueRepoShareToken({ repoId: PID, shareSessionId: "share-1:1" }, 600);
    const res = await get(["v", KEY, "img", "a.png"], token);
    expect(res.status).toBe(200);
  });
});

describe("/r/ 查看器页与「复制给 AI」只给出访客自己那条链接", () => {
  it("链接已撤销并重建：旧链接的会话在查看器页拿不到新链接", async () => {
    h.currentShareId = "share-new";
    const html = await (await get([], shareToken("share-old"))).text();
    expect(html).not.toContain("share-new");
  });

  it("链接已撤销并重建：旧链接的会话请求提示词 404", async () => {
    h.currentShareId = "share-new";
    const res = await get(["agent-prompt"], shareToken("share-old"));
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain("share-new");
  });

  it("同一条链接：查看器页带链接，提示词 200", async () => {
    h.currentShareId = "share-a";
    expect(await (await get([], shareToken("share-a"))).text()).toContain(`${MAIN}/share/share-a`);
    h.db = fakeDb([[{ id: "v-sys" }]]);
    const res = await get(["agent-prompt"], shareToken("share-a"));
    expect(res.status).toBe(200);
    expect((await res.json()).prompt).toContain("share-a");
  });

  it("账户令牌（主人、成员）看到项目当前的链接", async () => {
    h.currentShareId = "share-new";
    expect(await (await get([], userToken())).text()).toContain(`${MAIN}/share/share-new`);
    h.db = fakeDb([[{ id: "v-sys" }]]);
    expect((await get(["agent-prompt"], userToken())).status).toBe(200);
  });
});


it("冻结附件强制下载，不能在预览站同源执行 HTML", async () => {
  const res = await get(["v", KEY, "card-attachments", "files", "a".repeat(64)], shareToken("share-1"));
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(res.headers.get("Content-Disposition")).toBe("attachment");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
});


it("冻结附件需要访问凭证，非访客范围的版本不可读取", async () => {
  const rest = ["v", KEY, "card-attachments", "files", "a".repeat(64)];
  const req = new NextRequest(`http://preview.test/r/${PID}/${rest.join("/")}`);
  expect((await GET(req, { params: Promise.resolve({ pid: PID, rest }) })).status).toBe(401);
  h.lookupStatus = "not_found";
  expect((await get(rest, shareToken("share-1"))).status).toBe(404);
});
