import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { eq } from "drizzle-orm";
import { apiTokens, db, projectMembers, projects, users } from "@prd-lab/core";
import type { Gateway } from "../src/server";
import {
  addMember,
  bareGit,
  bareRevParse,
  cloneVersion,
  commitFiles,
  createCollabProject,
  createUser,
  git,
  initProject,
  newVersion,
  pushVersion,
  remoteUrl,
  resetDb,
  rpc,
  setVersionState,
  startGateway,
  tempDir,
  type TUser,
} from "./helpers";

let gw: Gateway;
let dataDir: string;
let owner: TUser;
let carol: TUser;

beforeAll(async () => {
  dataDir = tempDir("data");
  gw = await startGateway(dataDir);
});
afterAll(async () => {
  await gw?.close();
});
beforeEach(async () => {
  await resetDb();
  owner = await createUser("alice");
  carol = await createUser("carol");
});

describe("AC-1 建库与初始提交", () => {
  it("main 指向空树初始提交；同项目重试（同或不同 requestId）幂等且不重建", async () => {
    const pid = await createCollabProject(owner);
    const first = await rpc(gw.port, "POST", `/repos/${pid}/init`, { requestId: "r-1" });
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(true);
    expect(bareGit(dataDir, pid, ["cat-file", "-p", `${first.body.mainOid}^{tree}`]).stdout).toBe("");
    expect(bareGit(dataDir, pid, ["rev-list", "--count", "main"]).stdout).toBe("1");
    expect(bareGit(dataDir, pid, ["tag", "-l"]).stdout).toBe("");
    expect(bareGit(dataDir, pid, ["config", "receive.fsckObjects"]).stdout).toBe("true");

    const again = await rpc(gw.port, "POST", `/repos/${pid}/init`, { requestId: "r-1" });
    expect(again.body).toEqual({ mainOid: first.body.mainOid, created: false });
    // 主站重放 / 重试初始化会带新的 requestId：同项目仍按幂等成功，不重建（评审 M1）
    const other = await rpc(gw.port, "POST", `/repos/${pid}/init`, { requestId: "r-2" });
    expect(other.status).toBe(200);
    expect(other.body).toEqual({ mainOid: first.body.mainOid, created: false });
    expect(bareGit(dataDir, pid, ["rev-list", "--count", "main"]).stdout).toBe("1");
  });

  it("半成品仓库（没有 main）在无版本时重建；非协同项目 404", async () => {
    const pid = await createCollabProject(owner);
    mkdirSync(path.join(dataDir, `${pid}.git`), { recursive: true });
    writeFileSync(path.join(dataDir, `${pid}.git`, "junk"), "x");
    const r = await rpc(gw.port, "POST", `/repos/${pid}/init`, { requestId: "r-x" });
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(true);
    expect(existsSync(path.join(dataDir, `${pid}.git`, "junk"))).toBe(false);

    const plain = crypto.randomUUID();
    await db.insert(projects).values({ id: plain, name: "普通", ownerId: owner.id, kind: "upload" });
    expect((await rpc(gw.port, "POST", `/repos/${plain}/init`, { requestId: "r-y" })).status).toBe(404);
  });

  it("内部 RPC 需要服务密钥", async () => {
    const pid = await createCollabProject(owner);
    const res = await fetch(`http://127.0.0.1:${gw.port}/internal/v1/repos/${pid}/refs`);
    expect(res.status).toBe(401);
  });
});

describe("T4 认证、门禁与路径白名单 / AC-14 Git 部分", () => {
  it("无凭证 401；坏令牌 401；成员 clone 成功；非成员 404；已移除 403；撤销令牌 401；归档用户 401", async () => {
    const { pid } = await initProject(gw.port, owner);
    await addMember(pid, carol);
    const dave = await createUser("dave");
    const url = (t: string) => remoteUrl(gw.port, pid, t);
    const base = `http://127.0.0.1:${gw.port}/git/${pid}.git/info/refs?service=git-upload-pack`;

    expect((await fetch(base)).status).toBe(401);
    expect((await fetch(base, { headers: { authorization: "Bearer prd_bogusbogusbogusbogusbogusbogus12" } })).status).toBe(401);
    expect((await fetch(base, { headers: { authorization: `Basic ${Buffer.from(`x:${carol.token}`).toString("base64")}` } })).status).toBe(200);
    expect((await fetch(base, { headers: { authorization: `Bearer ${carol.token}` } })).status).toBe(200);

    const wc = tempDir("clone");
    expect((await git(wc, ["clone", "-q", url(carol.token), "c1"])).code).toBe(0);
    // team 可见的非成员也不能走 Git
    expect((await fetch(base, { headers: { authorization: `Bearer ${dave.token}` } })).status).toBe(404);
    const denied = await git(wc, ["clone", "-q", url(dave.token), "d1"]);
    expect(denied.code).not.toBe(0);

    // 移除成员 → 下一次请求 403
    await db.update(projectMembers).set({ removedAt: new Date() }).where(eq(projectMembers.userId, carol.id));
    expect((await fetch(base, { headers: { authorization: `Bearer ${carol.token}` } })).status).toBe(403);
    expect((await git(path.join(wc, "c1"), ["fetch", "-q"])).code).not.toBe(0);

    // 撤销令牌 → 401；归档用户 → 401
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.userId, owner.id));
    expect((await fetch(base, { headers: { authorization: `Bearer ${owner.token}` } })).status).toBe(401);
    const bob = await createUser("bob");
    await addMember(pid, bob, "admin");
    expect((await fetch(base, { headers: { authorization: `Bearer ${bob.token}` } })).status).toBe(200);
    await db.update(users).set({ archivedAt: new Date() }).where(eq(users.id, bob.id));
    expect((await fetch(base, { headers: { authorization: `Bearer ${bob.token}` } })).status).toBe(401);
  });

  it("项目改 private 不影响成员 Git；仓库未就绪 409；归档项目 404", async () => {
    const { pid } = await initProject(gw.port, owner);
    const base = `http://127.0.0.1:${gw.port}/git/${pid}.git/info/refs?service=git-upload-pack`;
    const h = { authorization: `Bearer ${owner.token}` };
    await db.update(projects).set({ visibility: "private" }).where(eq(projects.id, pid));
    expect((await fetch(base, { headers: h })).status).toBe(200);
    const { setRepoStatus } = await import("./helpers");
    await setRepoStatus(pid, "failed");
    expect((await fetch(base, { headers: h })).status).toBe(409);
    await setRepoStatus(pid, "ready");
    await db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, pid));
    expect((await fetch(base, { headers: h })).status).toBe(404);
  });

  it("只放行智能协议路径；哑协议、objects、HEAD 一律 404", async () => {
    const { pid } = await initProject(gw.port, owner);
    const h = { authorization: `Bearer ${owner.token}` };
    const u = (p: string) => `http://127.0.0.1:${gw.port}/git/${pid}.git${p}`;
    expect((await fetch(u("/info/refs"), { headers: h })).status).toBe(404); // 无 service = 哑协议
    expect((await fetch(u("/info/refs?service=git-foo"), { headers: h })).status).toBe(404);
    expect((await fetch(u("/HEAD"), { headers: h })).status).toBe(404);
    expect((await fetch(u("/objects/info/packs"), { headers: h })).status).toBe(404);
    expect((await fetch(u("/git-upload-pack"), { headers: h })).status).toBe(404); // GET 不放行
    expect((await fetch(`http://127.0.0.1:${gw.port}/git/../../etc/passwd`, { headers: h })).status).toBe(404);
  });
});

describe("分流只看原始路径（评审 O1）", () => {
  function rawGet(p: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port: gw.port, path: p, method: "GET", headers: { "x-collab-internal-secret": "gw-test-internal-secret" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      r.on("error", reject);
      r.end();
    });
  }
  it("/git/ 下的反斜杠与 ..（含 %2e%2e）路径到不了内部路由", async () => {
    const { pid } = await initProject(gw.port, owner);
    expect(await rawGet(`/internal/v1/repos/${pid}/refs`)).toBe(200);
    for (const p of [
      `/git/..\\internal/v1/repos/${pid}/refs`,
      `/git/%2e%2e/internal/v1/repos/${pid}/refs`,
      `/git/%2E%2e/internal/v1/repos/${pid}/refs`,
      `/git/.%2e/internal/v1/repos/${pid}/refs`,
      `/git/%5c../internal/v1/repos/${pid}/refs`,
    ]) {
      expect(await rawGet(p), p).toBe(400);
    }
    // /git/ 开头的合法形状之外一律 404，永远不进 /internal
    expect(await rawGet(`/git/x/internal/v1/repos/${pid}/refs`)).toBe(404);
  });
});

describe("AC-4 推送检查（整批拒绝，原因含正确命令）", () => {
  it("推 main、maint、release、未知引用、删除/新建版本分支、推别人的版本均被拒；混合批次合法那条也不写入", async () => {
    const { pid, mainOid } = await initProject(gw.port, owner);
    await addMember(pid, carol);
    const dave = await createUser("dave");
    await addMember(pid, dave);
    const vCarol = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const vDave = await newVersion(gw.port, pid, dave, { number: "V2", baseOid: mainOid });

    const wc = await cloneVersion(gw.port, pid, carol, vCarol);
    const head = await commitFiles(wc, { "a.md": "carol\n" }, "carol 的修改");

    const cases: Array<[string[], RegExp]> = [
      [["push", "origin", "HEAD:refs/heads/main"], /正式内容只能在审核通过后由平台写入/],
      [["push", "origin", `HEAD:refs/heads/maint/${vCarol}`], /维护线只能在订正定稿时由平台写入/],
      [["push", "origin", "HEAD:refs/tags/release/V1"], /定稿标签只能在定稿时由平台创建/],
      [["push", "origin", "HEAD:refs/heads/feature"], /不允许推送这个引用/],
      [["push", "origin", `:refs/heads/versions/${vCarol}`], /版本分支不能删除/],
      [["push", "origin", `HEAD:refs/heads/versions/${crypto.randomUUID()}`], /本项目没有这个版本/],
      [["push", "origin", `HEAD:refs/heads/versions/${vDave}`], /只有版本作者 dave 能推送/],
    ];
    for (const [args, re] of cases) {
      const r = await git(wc, args);
      expect(r.code, args.join(" ")).not.toBe(0);
      expect(r.stderr).toMatch(re);
    }
    const hint = (await git(wc, ["push", "origin", "HEAD:refs/heads/main"])).stderr;
    expect(hint).toContain(`git push origin HEAD:refs/heads/versions/${vCarol}`);

    // 混合批次：自己的版本（合法）+ main（越权）→ 整批拒绝
    const mixed = await git(wc, ["push", "origin", `HEAD:refs/heads/versions/${vCarol}`, "HEAD:refs/heads/main"]);
    expect(mixed.code).not.toBe(0);
    expect(bareRevParse(dataDir, pid, `refs/heads/versions/${vCarol}`)).toBe(mainOid);
    expect(bareRevParse(dataDir, pid, "refs/heads/main")).toBe(mainOid);

    // 合法推送成功，且可强推
    expect((await pushVersion(wc, vCarol)).code).toBe(0);
    expect(bareRevParse(dataDir, pid, `refs/heads/versions/${vCarol}`)).toBe(head);
    await git(wc, ["reset", "-q", "--hard", mainOid]);
    await commitFiles(wc, { "b.md": "rewrite\n" }, "改写");
    expect((await pushVersion(wc, vCarol)).code).not.toBe(0); // 非快进需要 --force
    expect((await pushVersion(wc, vCarol, true)).code).toBe(0);

    // 版本分支不能由推送创建：先删掉分支（平台侧模拟）再推
    bareGit(dataDir, pid, ["update-ref", "-d", `refs/heads/versions/${vCarol}`]);
    const create = await pushVersion(wc, vCarol);
    expect(create.code).not.toBe(0);
    expect(create.stderr).toMatch(/不能由推送创建/);
  });

  it("非草稿状态推送被拒（待审核 / 定稿中 / 定稿 / 已放弃），普通推送不做索引检查", async () => {
    const { pid, mainOid } = await initProject(gw.port, owner);
    await addMember(pid, carol);
    const v = await newVersion(gw.port, pid, carol, { number: "V1", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, carol, v);
    await commitFiles(wc, { "no-index.md": "没有 AGENTS.md 也能推\n" }, "c1");
    expect((await pushVersion(wc, v)).code).toBe(0);
    const msgs: Record<string, RegExp> = {
      pending: /已申请定稿，撤回后再改/,
      finalizing: /定稿处理中/,
      final: /已定稿/,
      abandoned: /已放弃/,
    };
    for (const [state, re] of Object.entries(msgs)) {
      await setVersionState(v, state as "pending");
      await commitFiles(wc, { [`${state}.md`]: state }, state);
      const r = await pushVersion(wc, v);
      expect(r.code, state).not.toBe(0);
      expect(r.stderr).toMatch(re);
    }
  });
});

describe("读接口", () => {
  it("refs / tree / blob / log / diff / is-ancestor / index-check", async () => {
    const { pid, mainOid } = await initProject(gw.port, owner);
    const v = await newVersion(gw.port, pid, owner, { number: "V1", baseOid: mainOid });
    const wc = await cloneVersion(gw.port, pid, owner, v);
    const c1 = await commitFiles(wc, { "docs/a.md": "line1\n", "img.bin": "\x00\x01\x02" }, "第一次");
    await git(wc, ["mv", "docs/a.md", "docs/b.md"]);
    const c2 = await commitFiles(wc, { "docs/b.md": "line1\nline2\n", "new.txt": "n\n" }, "第二次\n\n正文");
    expect((await pushVersion(wc, v)).code).toBe(0);

    const refs = await rpc(gw.port, "GET", `/repos/${pid}/refs`);
    expect(refs.body).toEqual({ main: mainOid, versions: { [v]: c2 }, maint: {}, tags: {} });

    const tree = await rpc(gw.port, "GET", `/repos/${pid}/tree?oid=${c2}`);
    expect(tree.body.entries.map((e: { path: string; type: string }) => `${e.type}:${e.path}`).sort()).toEqual(["blob:img.bin", "blob:new.txt", "tree:docs"]);
    const sub = await rpc(gw.port, "GET", `/repos/${pid}/tree?oid=${c2}&path=docs`);
    expect(sub.body.entries[0]).toMatchObject({ path: "docs/b.md", name: "b.md", type: "blob", size: 12 });
    expect((await rpc(gw.port, "GET", `/repos/${pid}/tree?oid=${c2}&path=../x`)).status).toBe(400);
    expect((await rpc(gw.port, "GET", `/repos/${pid}/tree?oid=${"f".repeat(40)}`)).status).toBe(404);

    const blobRes = await fetch(`http://127.0.0.1:${gw.port}/internal/v1/repos/${pid}/blob?oid=${c2}&path=docs/b.md`, {
      headers: { "x-collab-internal-secret": "gw-test-internal-secret" },
    });
    expect(blobRes.status).toBe(200);
    expect(await blobRes.text()).toBe("line1\nline2\n");
    expect(blobRes.headers.get("x-collab-blob-oid")).toMatch(/^[0-9a-f]{40}$/);
    expect(blobRes.headers.get("content-length")).toBe("12");
    expect((await rpc(gw.port, "GET", `/repos/${pid}/blob?oid=${c2}&path=docs`)).status).toBe(404);

    const log = await rpc(gw.port, "GET", `/repos/${pid}/log?to=${c2}&exclude=${mainOid}`);
    expect(log.body.commits.map((c: { oid: string }) => c.oid)).toEqual([c2, c1]);
    expect(log.body.commits[0]).toMatchObject({ subject: "第二次", body: "正文", parents: [c1], authorName: "Tester" });
    expect(log.body.truncated).toBe(false);
    const log1 = await rpc(gw.port, "GET", `/repos/${pid}/log?to=${c2}&limit=1`);
    expect(log1.body.truncated).toBe(true);

    const diff = await rpc(gw.port, "GET", `/repos/${pid}/diff?from=${c1}&to=${c2}`);
    const byPath = Object.fromEntries(diff.body.files.map((f: { path: string }) => [f.path, f]));
    expect(byPath["docs/b.md"]).toMatchObject({ status: "renamed", oldPath: "docs/a.md", additions: 1, deletions: 0 });
    expect(byPath["new.txt"]).toMatchObject({ status: "added", additions: 1 });
    const diff0 = await rpc(gw.port, "GET", `/repos/${pid}/diff?from=${mainOid}&to=${c1}`);
    expect(diff0.body.files.find((f: { path: string }) => f.path === "img.bin")).toMatchObject({ additions: null, deletions: null });

    expect((await rpc(gw.port, "GET", `/repos/${pid}/is-ancestor?ancestor=${mainOid}&descendant=${c2}`)).body.result).toBe(true);
    expect((await rpc(gw.port, "GET", `/repos/${pid}/is-ancestor?ancestor=${c2}&descendant=${mainOid}`)).body.result).toBe(false);

    const report = await rpc(gw.port, "POST", `/repos/${pid}/index-check`, { oid: c2 });
    expect(report.body.ok).toBe(false);
    expect(report.body.problems[0].code).toBe("agents_missing");

    expect((await rpc(gw.port, "POST", `/repos/${pid}/gc`)).body).toEqual({ ok: true });
  });
});

describe("D13 功能开关", () => {
  it("COLLAB_ENABLED 关闭时 /git/ 与内部 RPC 404", async () => {
    const { pid } = await initProject(gw.port, owner);
    process.env.COLLAB_ENABLED = "0";
    try {
      const res = await fetch(`http://127.0.0.1:${gw.port}/git/${pid}.git/info/refs?service=git-upload-pack`, {
        headers: { authorization: `Bearer ${owner.token}` },
      });
      expect(res.status).toBe(404);
      expect((await rpc(gw.port, "GET", `/repos/${pid}/refs`)).status).toBe(404);
    } finally {
      process.env.COLLAB_ENABLED = "1";
    }
  });
});

describe("大包推送、半双工代理与边界防护", () => {
  /**
   * 模拟 Nginx 缓冲代理的半双工行为：收齐客户端请求体后分片带 Content-Length 发给 gateway；
   * 一旦在请求体未发完前就收到 gateway 响应头，立刻停发剩余请求体并记录 earlyResponse=true（复现 Nginx 卡死根因）。
   */
  function startHalfDuplexProxy(targetPort: number): Promise<{
    port: number;
    earlyResponses: string[];
    close: () => Promise<void>;
  }> {
    const earlyResponses: string[] = [];
    const server = http.createServer((clientReq, clientRes) => {
      const chunks: Buffer[] = [];
      clientReq.on("data", (c: Buffer) => chunks.push(c));
      clientReq.on("end", () => {
        const body = Buffer.concat(chunks);
        const headers: Record<string, string | string[] | undefined> = { ...clientReq.headers };
        delete headers["transfer-encoding"];
        headers["content-length"] = String(body.length);
        let bodyFinished = false;
        let stopSending = false;
        const up = http.request(
          { host: "127.0.0.1", port: targetPort, method: clientReq.method, path: clientReq.url, headers },
          (upRes) => {
            if (!bodyFinished) {
              stopSending = true;
              earlyResponses.push(`${clientReq.method} ${clientReq.url} status=${upRes.statusCode}`);
            }
            clientRes.writeHead(upRes.statusCode ?? 502, upRes.headers);
            upRes.pipe(clientRes);
          },
        );
        up.on("error", () => {
          if (!clientRes.headersSent) clientRes.writeHead(502);
          clientRes.end();
        });
        if (body.length === 0) {
          bodyFinished = true;
          up.end();
          return;
        }
        // 分片写出大请求体，放大上游提前回响应头的竞态窗口
        const CHUNK = 128 * 1024;
        let offset = 0;
        const pump = () => {
          if (stopSending || up.destroyed) return;
          while (offset < body.length) {
            const slice = body.subarray(offset, Math.min(offset + CHUNK, body.length));
            offset += slice.length;
            const ok = up.write(slice);
            if (!ok) {
              up.once("drain", () => setImmediate(pump));
              return;
            }
            if (offset < body.length && offset % (512 * 1024) === 0) {
              setTimeout(pump, 5);
              return;
            }
          }
          bodyFinished = true;
          up.end();
        };
        pump();
      });
    });
    return new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        resolve({
          port: addr.port,
          earlyResponses,
          close: () => new Promise<void>((r) => server.close(() => r())),
        });
      });
    });
  }

  it("经半双工缓冲代理推送 6 MiB（触发 >1 MiB chunked 探针与大请求体）不会提前发响应头、正常完成并可完整拉回", async () => {
    const { pid, mainOid } = await initProject(gw.port, owner);
    const v = await newVersion(gw.port, pid, owner, { number: "V1", baseOid: mainOid });
    const proxy = await startHalfDuplexProxy(gw.port);
    try {
      const wc = await cloneVersion(proxy.port, pid, owner, v);
      const payload = randomBytes(6 * 1024 * 1024);
      writeFileSync(path.join(wc, "bundle.bin"), payload);
      await git(wc, ["add", "bundle.bin"]);
      expect((await git(wc, ["commit", "-q", "-m", "6 MiB 大包"])).code).toBe(0);
      const head = (await git(wc, ["rev-parse", "HEAD"])).stdout.trim();

      const pushed = await pushVersion(wc, v);
      expect(pushed.code, pushed.stderr).toBe(0);
      expect(proxy.earlyResponses).toEqual([]);
      expect(bareRevParse(dataDir, pid, `refs/heads/versions/${v}`)).toBe(head);

      // 通过同一半双工代理重新克隆，校验 6 MiB 文件字节一致
      const wc2 = await cloneVersion(proxy.port, pid, owner, v);
      expect(readFileSync(path.join(wc2, "bundle.bin")).equals(payload)).toBe(true);
    } finally {
      await proxy.close();
    }
  });

  it("推送超限（已知 Content-Length 与 chunked 流式超限）均准确返回 413 且不改引用", async () => {
    const { pid, mainOid } = await initProject(gw.port, owner);
    const v = await newVersion(gw.port, pid, owner, { number: "V1", baseOid: mainOid });
    const prevLimit = gw.ctx.config.maxPushBytes;
    gw.ctx.config.maxPushBytes = 64 * 1024;
    try {
      // 1. 已知 Content-Length 超限：预先 413 + Connection: close
      const clRes = await new Promise<{ status: number; conn: string | undefined }>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: gw.port,
            method: "POST",
            path: `/git/${pid}.git/git-receive-pack`,
            headers: {
              authorization: `Bearer ${owner.token}`,
              "content-type": "application/x-git-receive-pack-request",
              "content-length": String(128 * 1024),
            },
          },
          (res) => {
            res.resume();
            resolve({ status: res.statusCode ?? 0, conn: res.headers.connection });
          },
        );
        req.on("error", () => {});
        req.write(Buffer.alloc(16 * 1024, 0x61));
        setTimeout(() => req.destroy(), 2000).unref();
      });
      expect(clRes.status).toBe(413);
      expect(clRes.conn).toBe("close");

      // 2. chunked 流式超限：在未发 200 头前即中止并返回 413（而非先发 200 再断连）
      const chunkedRes = await new Promise<{ status: number; conn: string | undefined }>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: gw.port,
            method: "POST",
            path: `/git/${pid}.git/git-receive-pack`,
            headers: {
              authorization: `Bearer ${owner.token}`,
              "content-type": "application/x-git-receive-pack-request",
              "transfer-encoding": "chunked",
            },
          },
          (res) => {
            res.resume();
            resolve({ status: res.statusCode ?? 0, conn: res.headers.connection });
          },
        );
        req.on("error", () => {});
        for (let i = 0; i < 6; i++) req.write(Buffer.alloc(16 * 1024, 0x62));
        req.end();
      });
      expect(chunkedRes.status).toBe(413);
      expect(chunkedRes.conn).toBe("close");
      expect(bareRevParse(dataDir, pid, `refs/heads/versions/${v}`)).toBe(mainOid);
    } finally {
      gw.ctx.config.maxPushBytes = prevLimit;
    }
  });

  it("客户端上传中途断连后干净回收子进程与隔离目录，后续推送不受影响", async () => {
    const { pid, mainOid } = await initProject(gw.port, owner);
    const v = await newVersion(gw.port, pid, owner, { number: "V1", baseOid: mainOid });

    await new Promise<void>((resolve) => {
      const req = http.request({
        host: "127.0.0.1",
        port: gw.port,
        method: "POST",
        path: `/git/${pid}.git/git-receive-pack`,
        headers: {
          authorization: `Bearer ${owner.token}`,
          "content-type": "application/x-git-receive-pack-request",
          "content-length": String(2 * 1024 * 1024),
        },
      });
      req.on("error", () => {});
      // 发一小段伪 pack 头部后立刻断连
      req.write(Buffer.alloc(32 * 1024, 0x30));
      setTimeout(() => {
        req.destroy();
        resolve();
      }, 80);
    });

    await new Promise((r) => setTimeout(r, 300));
    const objEntries = readdirSync(path.join(dataDir, `${pid}.git`, "objects"));
    expect(objEntries.filter((n) => n.startsWith("incoming-"))).toEqual([]);

    // 后续正常推送照常成功
    const wc = await cloneVersion(gw.port, pid, owner, v);
    const head = await commitFiles(wc, { "after-abort.txt": "ok\n" }, "恢复后推送");
    expect((await pushVersion(wc, v)).code).toBe(0);
    expect(bareRevParse(dataDir, pid, `refs/heads/versions/${v}`)).toBe(head);
  });
});
