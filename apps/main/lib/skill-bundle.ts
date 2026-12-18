import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// archiver v8 类型滞后，运行时是 ZipArchive class（与 apps/main exports route 同 idiom）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import * as archiverMod from "archiver";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ZipArchive = (archiverMod as any).ZipArchive as new (opts?: {
  zlib?: { level?: number };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
}) => any;

export interface SkillBundlePaths {
  templateDir: string;
  repoRoot: string;
  cliBundlePath: string;
  cliPackageJsonPath: string;
}

/**
 * 兼容 Next dev / Next production build (.next/server/...) / Vitest（cwd 为仓库根）的目录定位。
 */
export function resolveSkillBundlePaths(): SkillBundlePaths {
  const here = dirname(fileURLToPath(import.meta.url));
  const cwd = process.cwd();
  const candidates = [
    join(/*turbopackIgnore: true*/ here, "skill-template"),
    join(/*turbopackIgnore: true*/ cwd, "lib", "skill-template"),
    join(/*turbopackIgnore: true*/ cwd, "apps", "main", "lib", "skill-template"),
    resolve(/*turbopackIgnore: true*/ here, "..", "..", "..", "lib", "skill-template"),
  ];
  const templateDir = candidates.find((dir) => existsSync(join(/*turbopackIgnore: true*/ dir, "SKILL.md")));
  if (!templateDir) {
    throw new Error(`找不到 Skill 模板目录（已尝试：${candidates.join(", ")}）`);
  }
  const repoRoot = resolve(/*turbopackIgnore: true*/ templateDir, "..", "..", "..", "..");
  return {
    templateDir,
    repoRoot,
    cliBundlePath: join(/*turbopackIgnore: true*/ repoRoot, "packages", "prd-cli", "dist", "prd.cjs"),
    cliPackageJsonPath: join(/*turbopackIgnore: true*/ repoRoot, "packages", "prd-cli", "package.json"),
  };
}

export interface SkillMetadata {
  skillVersion: string;
  cliVersion: string;
  hasCliBundle: boolean;
}

export async function getSkillMetadata(): Promise<SkillMetadata> {
  const paths = resolveSkillBundlePaths();
  const [versionRaw, cliPkgRaw] = await Promise.all([
    readFile(join(paths.templateDir, "version.txt"), "utf8"),
    readFile(paths.cliPackageJsonPath, "utf8"),
  ]);
  const cliPkg = JSON.parse(cliPkgRaw) as { version?: string };
  return {
    skillVersion: versionRaw.trim(),
    cliVersion: (cliPkg.version ?? "2.0.0").trim(),
    hasCliBundle: existsSync(paths.cliBundlePath),
  };
}

async function listSortedFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();
}

/**
 * 打包一站式 `prd-publish-skill.zip`：
 * - 顶层目录 `prd-publish/`
 * - 所有 `.md` 模板（SKILL.md / README.md / examples.md / references/*.md）的 `{{ENDPOINT}}` 替换为浏览器视角主站 origin
 * - 动态生成 `config.json`（JSON 序列化，供内置 `scripts/prd.cjs` 自动读取默认站点地址）
 * - 随包附带零依赖单文件 CLI+MCP `scripts/prd.cjs`（0o755）及本地辅助脚本 `scripts/*.mjs`（0o755）
 */
export async function buildSkillZip(rawEndpoint: string): Promise<Buffer> {
  const endpoint = rawEndpoint.replace(/\/+$/, "");
  const paths = resolveSkillBundlePaths();
  if (!existsSync(paths.cliBundlePath)) {
    throw new Error(
      `缺少独立 CLI 产物 ${paths.cliBundlePath}，请先运行 pnpm --filter @prd-lab/prd-cli build`,
    );
  }

  const [skillRaw, readmeRaw, examplesRaw, versionRaw, cliPkgRaw, cliBundleBuf, refNames, scriptNames] =
    await Promise.all([
      readFile(join(paths.templateDir, "SKILL.md"), "utf8"),
      readFile(join(paths.templateDir, "README.md"), "utf8"),
      readFile(join(paths.templateDir, "examples.md"), "utf8"),
      readFile(join(paths.templateDir, "version.txt"), "utf8"),
      readFile(paths.cliPackageJsonPath, "utf8"),
      readFile(paths.cliBundlePath),
      listSortedFiles(join(paths.templateDir, "references")),
      listSortedFiles(join(paths.templateDir, "scripts")),
    ]);

  const cliPkg = JSON.parse(cliPkgRaw) as { version?: string };
  const skillVersion = versionRaw.trim();
  const cliVersion = (cliPkg.version ?? "2.0.0").trim();
  const configJson = `${JSON.stringify({ endpoint, skillVersion, cliVersion }, null, 2)}\n`;

  const refFiles = await Promise.all(
    refNames.map(async (name) => ({
      name,
      content: (await readFile(join(paths.templateDir, "references", name), "utf8")).replaceAll(
        "{{ENDPOINT}}",
        endpoint,
      ),
    })),
  );

  const scriptFiles = await Promise.all(
    scriptNames.map(async (name) => ({
      name,
      buf: await readFile(join(paths.templateDir, "scripts", name)),
    })),
  );

  const archive = new ZipArchive({ zlib: { level: 9 } });
  const chunks: Buffer[] = [];

  return new Promise<Buffer>((resolveP, rejectP) => {
    archive.on("data", (c: Buffer) => chunks.push(c));
    archive.on("end", () => resolveP(Buffer.concat(chunks)));
    archive.on("error", (e: Error) => rejectP(e));

    archive.append(Buffer.from(skillRaw.replaceAll("{{ENDPOINT}}", endpoint), "utf8"), {
      name: "prd-publish/SKILL.md",
    });
    archive.append(Buffer.from(readmeRaw.replaceAll("{{ENDPOINT}}", endpoint), "utf8"), {
      name: "prd-publish/README.md",
    });
    archive.append(Buffer.from(examplesRaw.replaceAll("{{ENDPOINT}}", endpoint), "utf8"), {
      name: "prd-publish/examples.md",
    });
    archive.append(Buffer.from(`${skillVersion}\n`, "utf8"), {
      name: "prd-publish/version.txt",
    });
    archive.append(Buffer.from(configJson, "utf8"), {
      name: "prd-publish/config.json",
    });

    for (const ref of refFiles) {
      archive.append(Buffer.from(ref.content, "utf8"), {
        name: `prd-publish/references/${ref.name}`,
      });
    }

    archive.append(cliBundleBuf, {
      name: "prd-publish/scripts/prd.cjs",
      mode: 0o755,
    });
    for (const script of scriptFiles) {
      archive.append(script.buf, {
        name: `prd-publish/scripts/${script.name}`,
        mode: 0o755,
      });
    }

    archive.finalize().catch(rejectP);
  });
}
