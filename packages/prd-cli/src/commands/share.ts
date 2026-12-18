import type { CAC } from "cac";
import { API } from "../lib/api-paths";
import { readClientOrExit } from "../lib/client";
import { outputError, outputResult, type OutputOptions } from "../lib/output";
import { generateSharePassword } from "../lib/share-password";
import { readProjectRc } from "../lib/rc";
import { resolveProjectVersion } from "../lib/upload";
import type { ApiClient } from "../lib/api-client";
import { collabFail, rawFlag, resolveCollabShareTarget } from "./collab";

interface ActiveShare {
  shareId: string;
  createdAt: string;
  passwordVersion: number;
  hasPassword: boolean;
}

interface GetShareResponse {
  share: ActiveShare | null;
}

interface CreatedShareResponse {
  share: ActiveShare;
}

function buildShareUrl(endpoint: string, shareId: string): string {
  // 主站 endpoint 可能是 http://app.local 或 http://localhost:3000
  // 访客访问入口在 /share/{shareId}（详见 apps/main/app/share/[shareId]/page.tsx）
  return `${endpoint.replace(/\/$/, "")}/share/${shareId}`;
}

async function fetchActiveShare(client: ApiClient, vid: string): Promise<ActiveShare | null> {
  const res = await client.get<GetShareResponse>(API.versionShares(vid));
  if (res.status !== 200 || !res.data) return null;
  return res.data.share;
}

/**
 * S19：share 绑方案（version）级。vid 位置参数可省略——省略时读工作目录
 * .prdrc.json 的 projectName/versionName 解析（不 autoCreate，找不到直接报错）。
 */
async function resolveVid(
  client: ApiClient,
  vidArg: string | undefined,
  opts: OutputOptions,
): Promise<string> {
  if (vidArg) return vidArg;
  const rc = readProjectRc(process.cwd());
  if (!rc?.projectName || !rc?.versionName) {
    outputError(
      {
        status: 400,
        error_code: "validation_error",
        message: "缺少方案 id：请传 <vid>，或在含 .prdrc.json 的项目目录内执行",
      },
      opts,
    );
  }
  try {
    const resolved = await resolveProjectVersion(client, rc!.projectName, rc!.versionName);
    return resolved.versionId;
  } catch (e) {
    outputError(
      {
        status: 400,
        error_code: "validation_error",
        message: `按 .prdrc.json 解析方案失败：${e instanceof Error ? e.message : String(e)}`,
      },
      opts,
    );
  }
}

export function registerShareCommands(cli: CAC): void {
  cli
    .command(
      "share create [vid]",
      "为方案创建分享链接（访客可看方案下所有版本，新上传自动可见；默认无密码）",
    )
    .option("--password <pw>", "显式指定访问密码（6-200 字符）")
    .option("--random", "由 CLI 用 crypto.randomInt 生成 6 位数访问密码")
    .option("--rotate", "若已有 active share，先 revoke 旧的再创建新的")
    .option("--json", "输出单行 JSON")
    .action(
      async (
        vidArg: string | undefined,
        opts: OutputOptions & { password?: string; random?: boolean; rotate?: boolean },
      ) => {
        const client = readClientOrExit();
        // 协同项目：分享是项目级，传项目 ID 或在项目目录内执行，落到其系统方案（设计 D9）
        const collab = await resolveCollabShareTarget(client, vidArg).catch((e) => collabFail(e, opts));
        const vid = collab ? collab.versionId : await resolveVid(client, vidArg, opts);
        const scopeNote = collab
          ? `      访客可查看该协同项目的所有版本（草稿、待审核、定稿），之后的推送自动可见`
          : `      访客可查看该方案的所有版本，之后 push 的新版本自动可见`;

        // 密码可选：--password 显式设密码 > --random 随机生成 > 默认无密码。
        let password: string | null;
        if (opts.password != null) {
          // cac 会把纯数字 flag 解析为 number 并吞掉前导零，优先取原始 argv 字符串
          password = rawFlag("password", opts.password) ?? String(opts.password);
          if (password.length < 6 || password.length > 200) {
            outputError(
              { status: 400, error_code: "validation_error", message: "password 长度需 6..200" },
              opts,
            );
          }
        } else if (opts.random) {
          password = generateSharePassword();
        } else {
          password = null;
        }

        // --rotate：先看有没有 active，有就 revoke
        if (opts.rotate) {
          const existing = await fetchActiveShare(client, vid);
          if (existing) {
            const del = await client.delete(API.share(existing.shareId));
            if (del.status !== 204) {
              outputError({ status: del.status, ...del.error }, opts);
            }
          }
        }

        // 无密码时不传 password 字段；后端将其视为无密码链接。
        const res = await client.postJson<CreatedShareResponse>(
          API.versionShares(vid),
          password === null ? {} : { password },
        );
        if (res.status !== 201 || !res.data) {
          outputError({ status: res.status, ...res.error }, opts);
        }
        const share = res.data!.share;
        const shareUrl = buildShareUrl(client.endpoint, share.shareId);
        const payload = {
          shareId: share.shareId,
          shareUrl,
          password,
          passwordVersion: share.passwordVersion,
          createdAt: share.createdAt,
          ...(collab ? { kind: "collab" as const, projectId: collab.project.id } : {}),
        };
        outputResult(payload, opts, (d) =>
          d.password === null
            ? [
                `[prd] ✓ 已创建分享链接（无密码）`,
                `      链接: ${d.shareUrl}`,
                scopeNote,
                `      任何拿到链接的人都能查看，请勿公开转发`,
              ].join("\n")
            : [
                `[prd] ✓ 已创建分享链接`,
                `      链接: ${d.shareUrl}`,
                `      密码: ${d.password}  (只显示一次，请保存)`,
                scopeNote,
              ].join("\n"),
        );
      },
    );

  cli
    .command("share list [vid]", "查询某方案的活跃分享链接（不含密码）")
    .option("--json", "输出单行 JSON")
    .action(async (vidArg: string | undefined, opts: OutputOptions) => {
      const client = readClientOrExit();
      const collab = await resolveCollabShareTarget(client, vidArg).catch((e) => collabFail(e, opts));
      const vid = collab ? collab.versionId : await resolveVid(client, vidArg, opts);
      const res = await client.get<GetShareResponse>(API.versionShares(vid));
      if (res.status !== 200 || !res.data) {
        outputError({ status: res.status, ...res.error }, opts);
      }
      const share = res.data!.share;
      if (!share) {
        outputResult({ share: null }, opts, () => "(无活跃分享链接)");
        return;
      }
      const shareUrl = buildShareUrl(client.endpoint, share.shareId);
      outputResult(
        { ...share, shareUrl, ...(collab ? { kind: "collab" as const, projectId: collab.project.id } : {}) },
        opts,
        (d) =>
          `${d.shareId}  ${d.hasPassword ? "有密码" : "无密码"}  pv=${d.passwordVersion}  ${d.createdAt}\n  url: ${shareUrl}`,
      );
    });

  cli
    .command("share password [vid]", "原地设置、修改或移除已有分享链接的访问密码（不换链接）")
    .option("--set <pw>", "设置或修改为指定密码（6-200 字符）")
    .option("--random", "由 CLI 用 crypto.randomInt 生成 6 位数访问密码")
    .option("--remove", "移除当前访问密码（改为无密码访问）")
    .option("--json", "输出单行 JSON")
    .action(
      async (
        vidArg: string | undefined,
        opts: OutputOptions & { set?: string; random?: boolean; remove?: boolean },
      ) => {
        const rawSet = rawFlag("set", opts.set);
        const modeCount = (rawSet !== undefined ? 1 : 0) + (opts.random ? 1 : 0) + (opts.remove ? 1 : 0);
        if (modeCount !== 1) {
          outputError(
            {
              status: 400,
              error_code: "validation_error",
              message: "请精确指定一种操作：--set <密码>、--random 或 --remove",
            },
            opts,
          );
        }

        let action: "set" | "remove";
        let password: string | null = null;
        if (opts.remove) {
          action = "remove";
        } else {
          action = "set";
          password = rawSet !== undefined ? rawSet : generateSharePassword();
          if (password.length < 6 || password.length > 200) {
            outputError(
              { status: 400, error_code: "validation_error", message: "password 长度需 6..200" },
              opts,
            );
          }
        }

        const client = readClientOrExit();
        const collab = await resolveCollabShareTarget(client, vidArg).catch((e) => collabFail(e, opts));
        const vid = collab ? collab.versionId : await resolveVid(client, vidArg, opts);

        const listRes = await client.get<GetShareResponse>(API.versionShares(vid));
        if (listRes.status !== 200 || !listRes.data) {
          outputError({ status: listRes.status, ...listRes.error }, opts);
        }
        const existing = listRes.data!.share;
        if (!existing) {
          outputError(
            {
              status: 404,
              error_code: "share_not_found",
              message: "当前没有活跃分享链接，请先 prd share create 创建",
            },
            opts,
          );
        }

        const patchBody = action === "set" ? { action: "set", password } : { action: "remove" };
        const patchRes = await client.patchJson<CreatedShareResponse>(API.share(existing!.shareId), patchBody);
        if (patchRes.status !== 200 || !patchRes.data) {
          outputError({ status: patchRes.status, ...patchRes.error }, opts);
        }
        const share = patchRes.data!.share;
        const shareUrl = buildShareUrl(client.endpoint, share.shareId);
        const payload = {
          shareId: share.shareId,
          shareUrl,
          password,
          hasPassword: share.hasPassword,
          passwordVersion: share.passwordVersion,
          createdAt: share.createdAt,
          ...(collab ? { kind: "collab" as const, projectId: collab.project.id } : {}),
        };
        outputResult(payload, opts, (d) =>
          d.hasPassword
            ? [
                `[prd] ✓ 已更新访问密码（原分享链接保持不变）`,
                `      链接: ${d.shareUrl}`,
                `      密码: ${d.password}  (只显示一次，请保存)`,
              ].join("\n")
            : [`[prd] ✓ 已移除访问密码（原分享链接保持不变）`, `      链接: ${d.shareUrl}`].join("\n"),
        );
      },
    );

  cli
    .command("share revoke <shareId>", "撤销分享链接")
    .option("--json", "输出单行 JSON")
    .action(async (shareId: string, opts: OutputOptions) => {
      const client = readClientOrExit();
      const res = await client.delete(API.share(shareId));
      if (res.status !== 204) {
        outputError({ status: res.status, ...res.error }, opts);
      }
      outputResult({ revoked: true, shareId }, opts, () => `[prd] ✓ 已撤销 ${shareId}`);
    });
}
