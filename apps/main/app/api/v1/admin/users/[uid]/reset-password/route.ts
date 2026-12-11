import { getSession } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { resetAccountPassword } from "@/lib/auth/accounts";
import { readAccountBody } from "@/lib/auth/account-input";
import { accountErrorResponse } from "@/lib/auth/account-errors";
import { assertAdminSessionPreflight, assertSameOriginCsrf, noStore } from "@/lib/auth/account-session";

export async function POST(request: Request, context: { params: Promise<{ uid: string }> }) {
  try {
    assertSameOriginCsrf(request);
    const session = await getSession();
    if (!session) return noStore(errorResponse("unauthorized"));
    await assertAdminSessionPreflight(session);
    const { uid } = await context.params;
    return noStore(Response.json(await resetAccountPassword(session, uid, await readAccountBody(request))));
  } catch (error) { return noStore(accountErrorResponse(error)); }
}
