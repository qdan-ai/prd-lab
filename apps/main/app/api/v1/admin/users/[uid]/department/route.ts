import { isUuid } from "@prd-lab/core";
import { getSession } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { accountErrorResponse } from "@/lib/auth/account-errors";
import { readAccountBody } from "@/lib/auth/account-input";
import {
  assertAdminSessionPreflight,
  assertSameOriginCsrf,
  noStore,
} from "@/lib/auth/account-session";
import { setUserDepartment } from "@/lib/auth/departments";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ uid: string }> },
) {
  try {
    assertSameOriginCsrf(request);
    const session = await getSession();
    if (!session) return noStore(errorResponse("unauthorized"));
    await assertAdminSessionPreflight(session);
    const { uid } = await context.params;
    if (!isUuid(uid)) return noStore(errorResponse("not_found"));
    const body = await readAccountBody(request);
    return noStore(
      Response.json(await setUserDepartment(session, uid, body, { preflightDone: true })),
    );
  } catch (error) {
    return noStore(accountErrorResponse(error));
  }
}
