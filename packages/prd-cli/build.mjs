// esbuild 打包：
//   1) dist/cli.js  — 仓库开发/测试用 ESM 产物（external 依赖，保持历史路径兼容）
//   2) dist/prd.cjs — 零外部依赖单文件 CJS 产物（随 Skill 包 /api/v1/skill 一站式下发，仅需 Node 20+）
import { build } from "esbuild";
import { chmodSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8"));
const cliVersion = pkg.version || "2.0.0";

const SHARED = {
  bundle: true,
  platform: "node",
  target: "node20",
  banner: { js: "#!/usr/bin/env node" },
  define: {
    __PRD_CLI_VERSION__: JSON.stringify(cliVersion),
  },
  legalComments: "none",
  sourcemap: false,
};

const targets = [
  {
    entry: "src/cli.ts",
    out: "dist/cli.js",
    format: "esm",
    external: ["node:*", "archiver", "cac", "open"],
    minify: false,
  },
  {
    entry: "src/cli.ts",
    out: "dist/prd.cjs",
    format: "cjs",
    // 除 Node 内置模块外全量内联，供 PM 电脑无 node_modules 直接运行
    external: ["node:*"],
    minify: true,
  },
];

for (const t of targets) {
  await build({
    ...SHARED,
    format: t.format,
    external: t.external,
    minify: t.minify,
    entryPoints: [resolve(__dirname, t.entry)],
    outfile: resolve(__dirname, t.out),
  });
  chmodSync(resolve(__dirname, t.out), 0o755);
  console.log(`[prd-cli] built ${t.out} (v${cliVersion})`);
}
