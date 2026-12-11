import { getSession } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { accountErrorResponse } from "@/lib/auth/account-errors";
import { readAccountBody } from "@/lib/auth/account-input";
import {
  assertAdminSessionPreflight,
  assertSameOriginCsrf,
  noStore,
} from "@/lib/auth/account-session";
import { createDepartment, listDepartments } from "@/lib/auth/departments";

export async function GET() {
  try {
    const session = await getSession();
    if (!session) return noStore(errorResponse("unauthorized"));
    return noStore(Response.json({ departments: await listDepartments(session) }));
  } catch (error) {
    return noStore(accountErrorResponse(error));
  }
}

export async function POST(request: Request) {
  try {
    assertSameOriginCsrf(request);
    const session = await getSession();
    if (!session) return noStore(errorResponse("unauthorized"));
    await assertAdminSessionPreflight(session);
    const body = await readAccountBody(request);
    const department = await createDepartment(session, body, { preflightDone: true });
    return noStore(Response.json({ department }, { status: 201 }));
  } catch (error) {
    return noStore(accountErrorResponse(error));
  }
}
