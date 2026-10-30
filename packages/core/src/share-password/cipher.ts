import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * 访问密码的可取回存储（只用于仓库项目的项目级链接，见 ./store.ts）。
 *
 * - 密钥：HKDF-SHA-256(ikm = HMAC_SECRET 的 UTF-8 字节, salt = "prd-lab", info = PURPOSE)，32 字节。
 * - 算法：AES-256-GCM，每次加密随机 12 字节 IV，16 字节认证标签。
 * - AAD：`${PURPOSE}|${shareId}|${passwordVersion}`——密文挪到别的链接、或密码版本变了都解不开。
 * - 存储格式：`v1.` + base64url(iv ‖ 密文 ‖ 标签)，无填充。
 *
 * 写入时没有 HMAC_SECRET 抛错；读取时任何解不开的情况（格式不认识、被改、版本或链接对不上、密钥换过）返回 null。
 */

const PURPOSE = "prd-lab/share-password/v1";
const SALT = "prd-lab";
const FORMAT_PREFIX = "v1.";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

let cachedKey: { secret: string; key: Buffer } | null = null;

function keyOf(secret: string): Buffer {
  if (cachedKey?.secret === secret) return cachedKey.key;
  const key = Buffer.from(
    hkdfSync("sha256", Buffer.from(secret, "utf8"), Buffer.from(SALT, "utf8"), Buffer.from(PURPOSE, "utf8"), KEY_BYTES),
  );
  cachedKey = { secret, key };
  return key;
}

function aadOf(shareId: string, passwordVersion: number): Buffer {
  return Buffer.from(`${PURPOSE}|${shareId}|${passwordVersion}`, "utf8");
}

/** 加密一条链接在某个密码版本下的访问密码。 */
export function sealSharePassword(password: string, shareId: string, passwordVersion: number): string {
  const secret = process.env.HMAC_SECRET;
  if (!secret) throw new Error("HMAC_SECRET required");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyOf(secret), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadOf(shareId, passwordVersion));
  const body = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return FORMAT_PREFIX + Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
}

/** 解出访问密码；解不开一律返回 null。 */
export function openSharePassword(sealed: string | null, shareId: string, passwordVersion: number): string | null {
  if (!sealed || !sealed.startsWith(FORMAT_PREFIX)) return null;
  const encoded = sealed.slice(FORMAT_PREFIX.length);
  const raw = Buffer.from(encoded, "base64url");
  // 只认规范写法：Buffer 解码会跳过非法字符、容忍多余尾巴，重新编码对不上就不是本格式
  if (raw.toString("base64url") !== encoded) return null;
  const secret = process.env.HMAC_SECRET;
  if (!secret) return null;
  if (raw.length <= IV_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyOf(secret), raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(aadOf(shareId, passwordVersion));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
