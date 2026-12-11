import { listAccounts } from "@/lib/auth/accounts";
import { listDepartments } from "@/lib/auth/departments";
import { accountPageData } from "@/lib/account-ui/page-data";
import { AccountPage, AccountUnavailable } from "@/components/account/account-page";
import { UsersTable } from "@/components/account/users-table";

export default async function UsersPage() {
  // listAccounts locks and reads the actor's current DB role, even if the JWT still says admin.
  const result = await accountPageData("/admin/users", async (session) => {
    const users = await listAccounts(session);
    const departments = await listDepartments(session);
    return { users, departments };
  });
  if (!result) return <AccountUnavailable path="/admin/users" />;
  const currentActor = result.data.users.find((u) => u.id === result.session.userId);
  return (
    <AccountPage
      wide
      title="用户管理"
      userName={currentActor?.name ?? result.session.userName}
    >
      <UsersTable
        currentUserId={result.session.userId}
        initialUsers={result.data.users.map((user) => ({
          ...user,
          createdAt: user.createdAt.toISOString(),
        }))}
        initialDepartments={result.data.departments}
      />
    </AccountPage>
  );
}
