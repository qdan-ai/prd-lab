import { getSession } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { listAccounts } from "@/lib/auth/accounts";
import { accountErrorResponse } from "@/lib/auth/account-errors";
import { noStore } from "@/lib/auth/account-session";

export async function GET() {
  try {
    const session = await getSession();
    if (!session) return noStore(errorResponse("unauthorized"));
    return noStore(Response.json({ users: await listAccounts(session) }));
  } catch (error) { return noStore(accountErrorResponse(error)); }
}
