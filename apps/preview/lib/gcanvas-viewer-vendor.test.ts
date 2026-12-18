import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { currentViewerBundle, resolveViewerFile } from "./gcanvas-viewer";

const here = dirname(fileURLToPath(import.meta.url));
const vendor = resolve(here, "../vendor/gcanvas-viewer");
const updaterScript = resolve(here, "../scripts/update-gcanvas-viewer.mjs");
const prevEnv = process.env.GCANVAS_VIEWER_DIR;
beforeAll(() => {
  process.env.GCANVAS_VIEWER_DIR = vendor;
});
afterAll(() => {
  if (prevEnv === undefined) delete process.env.GCANVAS_VIEWER_DIR;
  else process.env.GCANVAS_VIEWER_DIR = prevEnv;
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function makeDist(dir: string, commit: string, builtAt: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "bundle.json"),
    JSON.stringify({
      name: "gcanvas-viewer",
      gcanvasCommit: commit,
      builtAt,
      entry: "gcanvas-viewer.js",
      css: "gcanvas-viewer.css",
    }),
  );
  writeFileSync(join(dir, "gcanvas-viewer.js"), `export const v = "${commit}";`);
  writeFileSync(join(dir, "gcanvas-viewer.css"), `.v-${commit}{}`);
}

function runUpdater(vendorDir: string, distDir: string, extraArgs: string[] = []): string {
  return execFileSync(process.execPath, [updaterScript, distDir, ...extraArgs], {
    env: { ...process.env, GCANVAS_VIEWER_DIR: vendorDir },
    encoding: "utf8",
  });
}

describe("提交进仓库的成品包", () => {
  it("current.json 指向完整的成品包，且包里每个文件都能经静态路由取到", () => {
    const bundle = currentViewerBundle();
    expect(bundle).not.toBeNull();
    const dir = join(vendor, bundle!.version);
    const files = walk(dir);
    expect(files.length).toBeGreaterThan(0);
    const blocked = files
      .map((f) => relative(dir, f).split("\\").join("/"))
      .filter((rel) => !resolveViewerFile([bundle!.version, ...rel.split("/")]).ok);
    expect(blocked).toEqual([]);
  });

  it("仓库内最多保留最近 2 个成品包版本，避免部署包滚雪球", () => {
    const versionDirs = readdirSync(vendor).filter((name) => {
      const p = join(vendor, name);
      return statSync(p).isDirectory() && existsSync(join(p, "bundle.json"));
    });
    expect(versionDirs.length).toBeLessThanOrEqual(2);
    expect(versionDirs).toContain(currentViewerBundle()!.version);
  });
});

describe("update-gcanvas-viewer 自动保留最近版本并清理旧版", () => {
  it("默认保留最近 2 版（当前版 + 上一版），自动清理更早旧版且不误删无关目录", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "gcv-prune-"));
    try {
      const vendorDir = join(sandbox, "vendor");
      const dist1 = join(sandbox, "dist1");
      const dist2 = join(sandbox, "dist2");
      const dist3 = join(sandbox, "dist3");
      const dist4 = join(sandbox, "dist4");

      makeDist(dist1, "11111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "2026-10-01T00:00:00.000Z");
      makeDist(dist2, "22222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "2026-10-02T00:00:00.000Z");
      makeDist(dist3, "33333333cccccccccccccccccccccccccccccccc", "2026-10-03T00:00:00.000Z");
      makeDist(dist4, "44444444dddddddddddddddddddddddddddddddd", "2026-10-04T00:00:00.000Z");

      // 无关目录（无 gcanvas-viewer bundle.json）绝不能被误删
      mkdirSync(join(vendorDir, "unrelated-notes"), { recursive: true });
      writeFileSync(join(vendorDir, "unrelated-notes", "readme.txt"), "keep");

      runUpdater(vendorDir, dist1);
      runUpdater(vendorDir, dist2);
      expect(existsSync(join(vendorDir, "11111111"))).toBe(true);
      expect(existsSync(join(vendorDir, "22222222"))).toBe(true);

      // --dry-run 仅预报不真删
      const dryOut = runUpdater(vendorDir, dist3, ["--dry-run"]);
      expect(dryOut).toContain("11111111");
      expect(existsSync(join(vendorDir, "11111111"))).toBe(true);
      expect(existsSync(join(vendorDir, "33333333"))).toBe(false);

      // --no-prune 保留全部 3 版
      runUpdater(vendorDir, dist3, ["--no-prune"]);
      expect(existsSync(join(vendorDir, "11111111"))).toBe(true);
      expect(existsSync(join(vendorDir, "22222222"))).toBe(true);
      expect(existsSync(join(vendorDir, "33333333"))).toBe(true);

      // 默认安装第 4 版 -> 保留 44444444 + 上一版 33333333，清理 11111111 与 22222222
      const pruneOut = runUpdater(vendorDir, dist4);
      expect(pruneOut).toContain("已清理旧版本（保留最近 2 版）");
      expect(existsSync(join(vendorDir, "44444444"))).toBe(true);
      expect(existsSync(join(vendorDir, "33333333"))).toBe(true);
      expect(existsSync(join(vendorDir, "22222222"))).toBe(false);
      expect(existsSync(join(vendorDir, "11111111"))).toBe(false);
      expect(existsSync(join(vendorDir, "unrelated-notes", "readme.txt"))).toBe(true);
      expect(JSON.parse(readFileSync(join(vendorDir, "current.json"), "utf8"))).toEqual({
        version: "44444444",
      });

      // --keep=1 仅保留当前版
      runUpdater(vendorDir, dist4, ["--keep=1"]);
      expect(existsSync(join(vendorDir, "44444444"))).toBe(true);
      expect(existsSync(join(vendorDir, "33333333"))).toBe(false);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
