import { db, isCollabEnabled, notTeamVersion, projectReadableBy, projects, users, versions } from "@prd-lab/core";
import { and, desc, eq, isNull } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { asRepoProject, findProjectForRepo, getRepoPushState, getTeamAccess } from "@prd-lab/core/repo";
import { auth, signOut } from "@/auth";
import { canEditProject, canChangeProjectVisibility, canManageSharesWith } from "@/lib/api/owner-check";
import { AccountUnavailable } from "@/components/account/account-page";
import { ProjectsHeader } from "@/components/layout/projects-header";
import { ProjectEmptyState } from "@/components/project-empty-state";
import { CommandSwitcher } from "@/components/command-switcher";
import { CreateDialog } from "@/components/create-dialog";
import { GlobalHotkeys } from "@/components/global-hotkeys";
import { RepoProjectView } from "@/components/repo-project";
import { CollabProjectView } from "@/components/collab/project-view";

type Params = Promise<{ pid: string }>;

/**
 * 项目落地页 SSR（S17）：
 *   ① 未登入 → redirect /login
 *   ② 项目不存在 / 已归档 → 404
 *   ③ 私有或部门范围外项目对非创建者/有效成员 → 404（防探测）
 *   ③' 协同项目：功能开关关闭 → 404；打开 → 渲染协同项目页（版本卡片流，数据来自 /api/collab/v1）
 *   ④ G-canvas 仓库项目 → 渲染仓库项目页（推送情况、访客链接、在查看器中打开；版本只读）
 *   ⑤ 有 ≥1 活跃方案 → redirect 到最新方案的版本页
 *   ⑥ 0 方案 → 渲染空状态引导新建方案
 */
export default async function ProjectLandingPage({ params }: { params: Params }) {
  const session = await auth();
  const { pid } = await params;

  if (session?.error === "authentication_unavailable") {
    return <AccountUnavailable path={`/projects/${pid}`} />;
  }

  if (!session?.user?.id) {
    redirect(`/login?callbackUrl=/projects/${pid}`);
  }

  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, pid), projectReadableBy(session.user.id)))
    .limit(1);
  const project = rows[0];
  if (!project) notFound();

  // Always check current DB role & active state instead of trusting 60s JWT cache.
  const [viewer] = await db
    .select({
      name: users.name,
      role: users.role,
      archivedAt: users.archivedAt,
      departmentId: users.departmentId,
    })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);
  if (!viewer || viewer.archivedAt !== null) notFound();

  const isAdmin = viewer.role === "admin" && viewer.archivedAt === null;
  const userName = viewer.name ?? session.user.name ?? "未命名";

  // Existing UI canManage means creator-only; download/visibility controls are separate capabilities.
  const canManage = canEditProject(
    { ownerId: project.ownerId },
    { userId: session.user.id },
  );
  const canChangeVisibility = canChangeProjectVisibility(
    project,
    { userId: session.user.id, isAdmin },
    project.visibility === "team" ? "private" : "team",
  );

  // 协同项目（设计 D13）：功能开关关闭时一律 404，旧的方案页逻辑不碰协同项目
  if (project.kind === "collab") {
    if (!isCollabEnabled()) notFound();
    return (
      <CollabProjectPage
        project={project}
        userId={session.user.id}
        canDelete={canManage}
        canChangeVisibility={canChangeVisibility}
        userName={userName}
        userDepartmentId={viewer.departmentId}
      />
    );
  }

  if (project.kind === "repo") {
    return (
      <RepoProjectPage
        project={project}
        canManage={canManage}
        canChangeVisibility={canChangeVisibility}
        userName={userName}
        userDepartmentId={viewer.departmentId}
      />
    );
  }

  const latest = await db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.projectId, pid), isNull(versions.archivedAt), notTeamVersion(versions.id)))
    .orderBy(desc(versions.seqNo))
    .limit(1);
  if (latest[0]) {
    redirect(`/projects/${pid}/versions/${latest[0].id}`);
  }

  return (
    <div className="min-h-screen flex flex-col bg-white">
      <ProjectsHeader
        userName={userName}
        logoutAction={async () => {
          "use server";
          await signOut({ redirectTo: "/login" });
        }}
      />
      <main className="flex-1 flex flex-col">
        <ProjectEmptyState projectId={pid} projectName={project.name} ownedByMe={canManage} />
      </main>
      <CommandSwitcher />
      <CreateDialog collabEnabled={isCollabEnabled()} userDepartmentId={viewer.departmentId} />
      <GlobalHotkeys />
    </div>
  );
}

async function RepoProjectPage({
  project,
  canManage,
  canChangeVisibility,
  userName,
  userDepartmentId,
}: {
  project: typeof projects.$inferSelect;
  canManage: boolean;
  canChangeVisibility: boolean;
  userName: string;
  userDepartmentId: string | null;
}) {
  const row = await findProjectForRepo(project.id);
  if (!row) notFound();
  const repo = asRepoProject(row);
  const push = await getRepoPushState(repo);
  const live = push.versions.filter((v) => !v.withdrawn);
  const session = await auth();
  const teamAccess = session?.user?.id ? await getTeamAccess(project.id, session.user.id) : null;
  const showMembers = !!teamAccess?.enabled && !!teamAccess.role;
  // 分享（访客链接、访问密码）：创建者，或团队项目的负责人、管理员；删除项目仍只看 canManage
  const canManageShare = !!session?.user?.id && canManageSharesWith({ ownerId: project.ownerId }, { userId: session.user.id }, teamAccess);

  return (
    <div className="min-h-screen flex flex-col bg-white">
      <ProjectsHeader
        userName={userName}
        logoutAction={async () => {
          "use server";
          await signOut({ redirectTo: "/login" });
        }}
      />
      <RepoProjectView
        project={{ id: project.id, name: project.name, visibility: project.visibility }}
        systemVersionId={repo.versionId}
        summary={push.project.summary}
        canManage={canManage}
        canManageShare={canManageShare}
        canChangeVisibility={canChangeVisibility}
        showMembers={showMembers}
        pushedAt={push.pushedAt}
        pushedBy={push.pushedBy}
        versions={live
          .map((v) => ({
            key: v.key,
            number: v.number,
            name: v.name,
            sealedAt: v.sealedAt,
            online: v.key === push.online.key,
          }))
          .reverse()}
        draft={push.draft ? { pushedAt: push.draft.pushedAt } : null}
      />
      <CommandSwitcher />
      <CreateDialog collabEnabled={isCollabEnabled()} userDepartmentId={userDepartmentId} />
      <GlobalHotkeys />
    </div>
  );
}

async function CollabProjectPage({
  project,
  userId,
  canDelete,
  canChangeVisibility,
  userName,
  userDepartmentId,
}: {
  project: typeof projects.$inferSelect;
  userId: string;
  canDelete: boolean;
  canChangeVisibility: boolean;
  userName: string;
  userDepartmentId: string | null;
}) {
  // 系统方案（界面不显示）：项目级分享挂在它上面
  const system = await db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.projectId, project.id), isNull(versions.archivedAt)))
    .orderBy(versions.seqNo)
    .limit(1);

  return (
    <div className="min-h-screen flex flex-col bg-white">
      <ProjectsHeader
        userName={userName}
        logoutAction={async () => {
          "use server";
          await signOut({ redirectTo: "/login" });
        }}
      />
      <CollabProjectView
        project={{ id: project.id, name: project.name, visibility: project.visibility }}
        currentUserId={userId}
        systemVersionId={system[0]?.id ?? null}
        canDelete={canDelete}
        canChangeVisibility={canChangeVisibility}
      />
      <CommandSwitcher />
      <CreateDialog collabEnabled userDepartmentId={userDepartmentId} />
      <GlobalHotkeys />
    </div>
  );
}
