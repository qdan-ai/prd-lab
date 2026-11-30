import { notFound, redirect } from "next/navigation";
import { getCollabMembership, getCollabProject, isCollabEnabled } from "@prd-lab/core";
import { findProjectForRepo, getTeamAccess, listMemberCandidates, loadTeamGate } from "@prd-lab/core/repo";
import { auth, signOut } from "@/auth";
import { ProjectsHeader } from "@/components/layout/projects-header";
import { CommandSwitcher } from "@/components/command-switcher";
import { CreateDialog } from "@/components/create-dialog";
import { GlobalHotkeys } from "@/components/global-hotkeys";
import { TeamMembersView, TeamNotOpenedView } from "@/components/team-members";
import { CollabMembersView } from "@/components/team-members/collab";

type Params = Promise<{ pid: string }>;

/**
 * 项目页「成员」：团队项目的成员可见；添加、改角色、移除只有负责人能做。
 * 从没开启过团队的 G-canvas 项目：负责人看到去 G-canvas 开启的提示，其他人 404。
 * 协同项目：功能开关打开且当前是有效成员才可见（否则 404），数据走 /api/collab/v1/projects/:pid/members。
 */
export default async function ProjectMembersPage({ params }: { params: Params }) {
  const session = await auth();
  const { pid } = await params;
  if (!session?.user?.id) redirect(`/login?callbackUrl=/projects/${pid}/members`);

  const collab = await getCollabProject(pid);
  if (collab) {
    if (!isCollabEnabled() || collab.archivedAt) notFound();
    const membership = await getCollabMembership(pid, session.user.id);
    if (membership.status !== "member") notFound();
    const accounts =
      membership.role === "lead" ? (await listMemberCandidates(pid)).map(({ id, name }) => ({ id, name })) : null;
    return (
      <div className="min-h-screen flex flex-col bg-white">
        <ProjectsHeader
          userName={session.user.name ?? "未命名"}
          logoutAction={async () => {
            "use server";
            await signOut({ redirectTo: "/login" });
          }}
        />
        <CollabMembersView project={{ id: pid, name: collab.name }} myRole={membership.role} accounts={accounts} />
        <CommandSwitcher />
        <CreateDialog collabEnabled />
        <GlobalHotkeys />
      </div>
    );
  }

  const row = await findProjectForRepo(pid);
  if (!row) notFound();
  const access = await getTeamAccess(pid, session.user.id);
  if (!access || !access.role) notFound();
  if (!access.enabled && (access.role !== "lead" || row.kind !== "repo")) notFound();
  const gate = access.enabled ? await loadTeamGate(pid) : null;

  return (
    <div className="min-h-screen flex flex-col bg-white">
      <ProjectsHeader
        userName={session.user.name ?? "未命名"}
        logoutAction={async () => {
          "use server";
          await signOut({ redirectTo: "/login" });
        }}
      />
      {gate ? (
        <TeamMembersView project={{ id: pid, name: row.name }} myRole={access.role} ready={gate.ready} />
      ) : (
        <TeamNotOpenedView project={{ id: pid, name: row.name }} />
      )}
      <CommandSwitcher />
      <CreateDialog collabEnabled={isCollabEnabled()} />
      <GlobalHotkeys />
    </div>
  );
}
