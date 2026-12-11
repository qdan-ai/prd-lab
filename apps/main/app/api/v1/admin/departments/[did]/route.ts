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
import { deleteDepartment, renameDepartment } from "@/lib/auth/departments";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ did: string }> },
) {
  try {
    assertSameOriginCsrf(request);
    const session = await getSession();
    if (!session) return noStore(errorResponse("unauthorized"));
    await assertAdminSessionPreflight(session);
    const { did } = await context.params;
    if (!isUuid(did)) return noStore(errorResponse("department_not_found"));
    const body = await readAccountBody(request);
    const department = await renameDepartment(session, did, body, { preflightDone: true });
    return noStore(Response.json({ department }));
  } catch (error) {
    return noStore(accountErrorResponse(error));
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ did: string }> },
) {
  try {
    assertSameOriginCsrf(request);
    const session = await getSession();
    if (!session) return noStore(errorResponse("unauthorized"));
    await assertAdminSessionPreflight(session);
    const { did } = await context.params;
    if (!isUuid(did)) return noStore(errorResponse("department_not_found"));
    await deleteDepartment(session, did, { preflightDone: true });
    return noStore(new Response(null, { status: 204 }));
  } catch (error) {
    return noStore(accountErrorResponse(error));
  }
}
