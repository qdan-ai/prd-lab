import { AuthenticationUnavailableError } from "@/lib/auth/errors";
import { cipherForNewShare, generateShareId, getShareWithPassword, hashPassword, db, shareLinks } from "@prd-lab/core";
import { getRepoShare } from "@prd-lab/core/repo";
import { getSession } from "@/lib/api/auth-guard";
import { errorResponse } from "@/lib/api/errors";
import { isPgError, PG_UNIQUE_VIOLATION } from "@/lib/api/pg-errors";
import { requestOrigin } from "@/lib/api/request-origin";
import { requireRepoShareManager, requireRepoShareReader, shareUrl } from "@/lib/repo/route-helpers";

type Ctx = { params: Promise<{ pid: string }> };

/**
 * GET /api/v1/repos/:pid/share → { share: { shareId, url, hasPassword, passwordVersion, createdAt, password } | null }
 * 仓库项目的项目级分享链接（挂在系统方案上，一仓库一条）。创建者可读；已开启团队协作时未移除的成员也可读。
 * `password` 是可取回的访问密码明文：没有密码、服务器没存（设密码早于可取回存储）或解不开时为 null。
 */
export async function GET(request: Request, { params }: Ctx) {
  let session;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return errorResponse("authentication_unavailable");
    throw e;
  }
  if (!session) return errorResponse("unauthorized");
  const { pid } = await params;
  const repo = await requireRepoShareReader(pid, session);
  if (repo instanceof Response) return repo;

  const share = await getShareWithPassword(repo.versionId);
  return Response.json(
    { share: share ? { ...shareView(request, share), password: share.password } : null },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

/**
 * POST /api/v1/repos/:pid/share  { password? }
 * 建项目级分享链接（创建者；团队项目另给负责人、管理员）；已有 → 409 share_already_exists。密码规则同方案级分享（可选，6..200）。
 * 带密码时同时存可取回的密文（share-password）。
 */
export async function POST(request: Request, { params }: Ctx) {
  let session;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof AuthenticationUnavailableError) return errorResponse("authentication_unavailable");
    throw e;
  }
  if (!session) return errorResponse("unauthorized");
  const { pid } = await params;
  const repo = await requireRepoShareManager(pid, session);
  if (repo instanceof Response) return repo;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("validation_error", "invalid JSON");
  }
  const password = (body as { password?: unknown } | null)?.password;
  if (password !== undefined && password !== null && password !== "") {
    if (typeof password !== "string") return errorResponse("validation_error", "password must be string");
    if (password.length < 6 || password.length > 200) {
      return errorResponse("validation_error", "password length must be 6..200");
    }
  }
  const plain = typeof password === "string" && password ? password : null;
  const passwordHash = plain ? await hashPassword(plain) : null;
  const id = generateShareId();

  try {
    await db.insert(shareLinks).values({
      id,
      versionId: repo.versionId,
      passwordHash,
      passwordVersion: 1,
      passwordCipher: await cipherForNewShare(repo.versionId, id, plain),
      createdBy: session.userId,
    });
  } catch (e) {
    if (isPgError(e, PG_UNIQUE_VIOLATION)) return errorResponse("share_already_exists");
    throw e;
  }
  const share = await getRepoShare(repo.versionId);
  if (!share) return errorResponse("validation_error", "insert returned no row");
  return Response.json({ share: shareView(request, share) }, { status: 201 });
}

function shareView(
  request: Request,
  share: { shareId: string; hasPassword: boolean; passwordVersion: number; createdAt: Date },
) {
  return {
    shareId: share.shareId,
    url: shareUrl(requestOrigin(request), share.shareId),
    hasPassword: share.hasPassword,
    /** 改密码 +1，建链接时为 1；本机记下的密码据此判断是否过期 */
    passwordVersion: share.passwordVersion,
    createdAt: share.createdAt,
  };
}
