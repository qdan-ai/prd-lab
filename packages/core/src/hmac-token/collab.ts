import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * 协同项目预览签名（设计 T7）。放在 URL 路径里：/c/<签名>/<pid>/<oid>/<路径>。
 * 与 /p、/r 的令牌同一密钥（HMAC_SECRET），但载荷必带 typ:"collab" 与 oid，两类令牌互不通用。
 *
 * 签名是可转交的短期凭证：预览站每次请求仍按主体复核当前权限（用户仍可读项目 / 分享未撤销且 pv 一致），
 * 所以复制给别人时，只在原主体仍有权限且未过期时有效。
 */

export const COLLAB_PREVIEW_TTL_SECONDS = 3600;

export type CollabPreviewSubject = { kind: "user"; userId: string } | { kind: "share"; shareId: string; pv: number };

export type CollabPreviewPayload = {
  typ: "collab";
  pid: string;
  oid: string;
  sub: CollabPreviewSubject;
  exp: number; // Unix 秒
  origin: string; // 签发时主站 origin，过期续期时的重定向目标（受签名保护）
};

export type VerifyCollabPreviewResult =
  | { ok: true; payload: CollabPreviewPayload }
  | { ok: false; reason: "malformed" | "bad_signature" | "wrong_type" | "mismatch" }
  | { ok: false; reason: "expired"; payload: CollabPreviewPayload };

function secret(): string {
  const s = process.env.HMAC_SECRET;
  if (!s) throw new Error("HMAC_SECRET required");
  return s;
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4), "base64");
}

function sign(body: string): string {
  return b64url(createHmac("sha256", secret()).update(body).digest());
}

export function issueCollabPreviewSig(
  input: { pid: string; oid: string; sub: CollabPreviewSubject; origin: string },
  ttlSeconds = COLLAB_PREVIEW_TTL_SECONDS,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const payload: CollabPreviewPayload = { typ: "collab", ...input, exp: nowSeconds + ttlSeconds };
  const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  return `${body}.${sign(body)}`;
}

/** 预览站：校验签名、类型，以及路径里的 pid/oid 与签名一致；过期时仍返回载荷供续期。 */
export function verifyCollabPreviewSig(
  sig: string,
  expected: { pid: string; oid: string },
  nowSeconds = Math.floor(Date.now() / 1000),
): VerifyCollabPreviewResult {
  const dot = sig.indexOf(".");
  if (dot <= 0 || dot !== sig.lastIndexOf(".")) return { ok: false, reason: "malformed" };
  const body = sig.slice(0, dot);
  const mac = sig.slice(dot + 1);
  const want = Buffer.from(sign(body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "bad_signature" };
  let payload: CollabPreviewPayload;
  try {
    payload = JSON.parse(unb64url(body).toString("utf8")) as CollabPreviewPayload;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (payload?.typ !== "collab" || typeof payload.oid !== "string" || typeof payload.pid !== "string") {
    return { ok: false, reason: "wrong_type" };
  }
  if (payload.pid !== expected.pid || payload.oid !== expected.oid) return { ok: false, reason: "mismatch" };
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds) return { ok: false, reason: "expired", payload };
  return { ok: true, payload };
}
