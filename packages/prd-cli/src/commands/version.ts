import type { CAC } from "cac";
import { API } from "../lib/api-paths";
import { readClientOrExit } from "../lib/client";
import { confirmDestructive } from "../lib/confirm";
import { outputError, outputResult, type OutputOptions } from "../lib/output";
import { getCollabVersion } from "../lib/collab-api";
import { collabVersionCreate } from "./collab";

type CollabVersionFlags = { number?: string; goal?: string; description?: string; revisionOf?: string };

interface VersionRow {
  id: string;
  projectId: string;
  name: string;
  seqNo: number;
  createdAt: string;
}

export function registerVersionCommands(cli: CAC): void {
  cli
    .command("version create <pid> <name>", "在项目下新建方案")
    .option("--number <number>", "协同项目：版本编号，如 V1.3（修订可省略，默认 <父编号>.<序号>）")
    .option("--goal <text>", "协同项目：版本目标")
    .option("--description <text>", "协同项目：初始描述，每行一条，可带「新增: / 调整: / 修复:」")
    .option("--revision-of <vid>", "协同项目：基于该定稿版本新增修订")
    .option("--json", "输出单行 JSON")
    .action(async (pid: string, name: string, opts: OutputOptions & CollabVersionFlags) => {
      const client = readClientOrExit();
      const res = await client.postJson<VersionRow>(API.projectVersions(pid), { name });
      // 协同项目：旧接口回 collab_requires_new_client（未做任何改动），改建版本
      if (res.status === 409 && res.error?.error_code === "collab_requires_new_client") {
        await collabVersionCreate(client, pid, name, opts);
        return;
      }
      if (res.status !== 201 || !res.data) {
        outputError({ status: res.status, ...res.error }, opts);
      }
      outputResult(res.data!, opts, (d) => `[prd] ✓ 新建方案 "${d.name}" (${d.id})`);
    });

  cli
    .command("version rename <vid> <newName>", "重命名方案")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, newName: string, opts: OutputOptions) => {
      const client = readClientOrExit();
      const res = await client.patchJson<VersionRow>(API.version(vid), { name: newName });
      if (res.status === 409 && res.error?.error_code === "collab_requires_new_client") {
        outputError(
          {
            status: 400,
            error_code: "unsupported_project_kind",
            message: `协同项目修改版本信息请改用：prd version edit ${vid} --name "${newName}"`,
          },
          opts,
        );
      }
      if (res.status === 404) {
        const collab = await getCollabVersion(client, vid).catch(() => null);
        if (collab) {
          outputError(
            {
              status: 400,
              error_code: "unsupported_project_kind",
              message: `协同项目修改版本信息请改用：prd version edit ${vid} --name "${newName}"`,
            },
            opts,
          );
        }
      }
      if (res.status === 404) {
        const collab = await getCollabVersion(client, vid).catch(() => null);
        if (collab) {
          outputError(
            {
              status: 400,
              error_code: "unsupported_project_kind",
              message: `协同版本修改信息请改用：prd version edit ${vid} --name "${newName}"`,
            },
            opts,
          );
        }
      }
      if (res.status !== 200 || !res.data) {
        outputError({ status: res.status, ...res.error }, opts);
      }
      outputResult(res.data!, opts, (d) => `[prd] ✓ 方案重命名为 "${d.name}"`);
    });

  cli
    .command("version archive <vid>", "归档方案（软删，包含所有版本快照）")
    .option("--yes", "跳过二次确认")
    .option("--json", "输出单行 JSON")
    .action(async (vid: string, opts: OutputOptions & { yes: boolean }) => {
      const ok = await confirmDestructive(`确认归档方案 ${vid}？`, opts.yes);
      if (!ok) {
        if (opts.json) {
          console.log(JSON.stringify({ cancelled: true }));
        } else {
          console.log("[prd] 已取消");
        }
        return;
      }
      const client = readClientOrExit();
      const res = await client.delete(API.version(vid));
      if (res.status === 409 && res.error?.error_code === "collab_requires_new_client") {
        outputError(
          {
            status: 400,
            error_code: "unsupported_project_kind",
            message: `协同项目放弃版本请改用：prd version abandon ${vid} --yes`,
          },
          opts,
        );
      }
      if (res.status === 404) {
        const collab = await getCollabVersion(client, vid).catch(() => null);
        if (collab) {
          outputError(
            {
              status: 400,
              error_code: "unsupported_project_kind",
              message: `协同项目放弃版本请改用：prd version abandon ${vid} --yes`,
            },
            opts,
          );
        }
      }
      if (res.status === 404) {
        const collab = await getCollabVersion(client, vid).catch(() => null);
        if (collab) {
          outputError(
            {
              status: 400,
              error_code: "unsupported_project_kind",
              message: `协同版本请改用：prd version abandon ${vid} --yes`,
            },
            opts,
          );
        }
      }
      if (res.status !== 204) {
        outputError({ status: res.status, ...res.error }, opts);
      }
      outputResult({ archived: true, versionId: vid }, opts, () => `[prd] ✓ 已归档方案 ${vid}`);
    });
}
