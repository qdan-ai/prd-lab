import { redirect } from "next/navigation";
import { and, eq, ne } from "drizzle-orm";
import { collabVersions, db, isCollabEnabled, isUuid, projects, shareLinks, versions } from "@prd-lab/core";
import { getShareSession } from "@/lib/share/share-session";
import { CollabShareView } from "@/components/collab/share-view";

/**
 * /share/[shareId] 的协同项目分支（设计 D9 / P8）：链接绑定的是协同项目的系统方案时，渲染项目级访客页
 * （版本卡片列表 / `?version=<版本ID>` 直达）；不是协同项目返回 null，分享页照旧。
 * 页面数据由客户端从 `/share/[shareId]/api/collab/**` 读取（凭分享会话 Cookie）。
 */
export async function renderCollabSharePage(
  shareId: string,
  search: Record<string, string | string[] | undefined>,
): Promise<React.ReactElement | null> {
  const [row] = await db
    .select({ kind: projects.kind, name: projects.name, archivedAt: projects.archivedAt, projectId: projects.id })
    .from(shareLinks)
    .innerJoin(versions, eq(versions.id, shareLinks.versionId))
    .innerJoin(projects, eq(projects.id, versions.projectId))
    .where(eq(shareLinks.id, shareId))
    .limit(1);
  if (!row || row.kind !== "collab") return null;
  if (!isCollabEnabled() || row.archivedAt) {
    return <CollabSharePanel title="链接不存在" message="该分享链接不存在或已被撤销。" />;
  }

  const raw = search.version;
  const version = typeof raw === "string" ? raw : null;
  const session = await getShareSession(shareId);
  if (session.kind === "revoked") return <CollabSharePanel title="分享已撤销" message="该分享链接已被撤销，无法再访问。" />;
  if (session.kind !== "ok") {
    // 输完密码回到同一个版本
    redirect(`/share/${shareId}/login${version && isUuid(version) ? `?version=${version}` : ""}`);
  }
  // 无效的版本参数（形状不对，或已放弃 / 别项目 / 不存在）在服务端直接回列表（设计 AC-15）
  if (raw !== undefined && (version === null || !isUuid(version))) redirect(`/share/${shareId}`);
  if (version !== null) {
    const [visible] = await db
      .select({ id: collabVersions.id })
      .from(collabVersions)
      .where(and(eq(collabVersions.id, version), eq(collabVersions.projectId, row.projectId), ne(collabVersions.state, "abandoned")))
      .limit(1);
    if (!visible) redirect(`/share/${shareId}`);
  }

  return <CollabShareView key={version ?? "list"} shareId={shareId} projectName={row.name} versionParam={version} />;
}

function CollabSharePanel({ title, message }: { title: string; message: string }) {
  return (
    <main className="min-h-screen flex items-center justify-center bg-ink-50">
      <div className="w-[400px] max-w-[calc(100vw-32px)] bg-white border border-ink-200 rounded-[var(--radius-lg)] shadow-[var(--shadow-popup)] p-8 text-center">
        <h1 className="text-[18px] font-semibold tracking-tight text-ink-900 mb-2">{title}</h1>
        <p className="text-[13px] text-ink-500 leading-[1.55]">{message}</p>
      </div>
    </main>
  );
}
