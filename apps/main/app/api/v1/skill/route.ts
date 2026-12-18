import { getSession } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { requestOrigin } from "@/lib/api/request-origin";
import { buildSkillZip } from "@/lib/skill-bundle";

export const runtime = "nodejs";

/**
 * GET /api/v1/skill
 *
 * 下发 PRD-Lab Publish Skill v2.0 一站式 zip 包：
 *   - SKILL.md / README.md / examples.md / references/*.md（{{ENDPOINT}} 替换为浏览器视角主站 origin）
 *   - config.json（动态写入当前站点 origin 与版本号）
 *   - scripts/prd.cjs（零依赖单文件 CLI + stdio MCP）与 scripts/*.mjs 本地辅助脚本
 *   - version.txt
 *
 * 鉴权：需登入（防爬虫；普通 PM 点一下「接入 AI 工具」页按钮即可下载）。
 */
export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return errorResponse("unauthorized");

  // 回归 O-1 修复：使用 requestOrigin(request)，生产经反代 / Next standalone 也能正确解析浏览器视角 origin
  const endpoint = requestOrigin(request);
  const zipBuffer = await buildSkillZip(endpoint);

  return new Response(new Uint8Array(zipBuffer), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="prd-publish-skill.zip"`,
      "Content-Length": String(zipBuffer.length),
      "Cache-Control": "private, no-store",
    },
  });
}
