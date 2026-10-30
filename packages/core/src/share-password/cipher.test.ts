import { createDecipheriv, hkdfSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSharePassword, sealSharePassword } from "./cipher";

const SECRET = "test-secret-for-share-password";
const SHARE = "aB3dE5fG7hJ9kL1m";

beforeEach(() => {
  process.env.HMAC_SECRET = SECRET;
});
afterEach(() => {
  process.env.HMAC_SECRET = SECRET;
});

const SAMPLES: Array<[string, string]> = [
  ["ASCII", "secret-123"],
  ["中文", "访客密码六个字"],
  ["emoji", "🔐🙂🚀🎉🌈🍀"],
  ["最长的中文（200 个字）", "密".repeat(200)],
  ["最长的 emoji（JS 长度 200）", "🙂".repeat(100)],
];

describe("加密与解密", () => {
  it.each(SAMPLES)("%s：原样解回", (_label, password) => {
    const sealed = sealSharePassword(password, SHARE, 3);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed.includes(password)).toBe(false);
    expect(openSharePassword(sealed, SHARE, 3)).toBe(password);
  });

  it("最长输入的密文长度在预期之内（≤ 841 个字符）", () => {
    expect(sealSharePassword("密".repeat(200), SHARE, 1).length).toBeLessThanOrEqual(841);
  });

  it("同一个密码加密两次，IV 与密文都不一样", () => {
    const a = sealSharePassword("secret-123", SHARE, 1);
    const b = sealSharePassword("secret-123", SHARE, 1);
    expect(a).not.toBe(b);
    expect(Buffer.from(a.slice(3), "base64url").subarray(0, 12)).not.toEqual(Buffer.from(b.slice(3), "base64url").subarray(0, 12));
  });

  it("格式与规格一致：12 字节 IV ‖ 密文 ‖ 16 字节标签，HKDF-SHA-256 派生密钥，AAD 绑定用途、链接号、版本号", () => {
    const sealed = sealSharePassword("secret-123", SHARE, 7);
    const raw = Buffer.from(sealed.slice(3), "base64url");
    expect(raw.length).toBe(12 + Buffer.byteLength("secret-123") + 16);
    const key = Buffer.from(hkdfSync("sha256", Buffer.from(SECRET), Buffer.from("prd-lab"), Buffer.from("prd-lab/share-password/v1"), 32));
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(`prd-lab/share-password/v1|${SHARE}|7`));
    d.setAuthTag(raw.subarray(raw.length - 16));
    expect(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8")).toBe("secret-123");
  });
});

describe("解不开一律返回 null，不抛错", () => {
  const sealed = () => sealSharePassword("secret-123", SHARE, 2);

  it("密码版本号对不上", () => {
    expect(openSharePassword(sealed(), SHARE, 3)).toBeNull();
  });

  it("挪到别的链接上", () => {
    expect(openSharePassword(sealed(), "otherShareId0001", 2)).toBeNull();
  });

  it("改了一个字节（IV、密文、标签各一处）", () => {
    const s = sealed();
    const raw = Buffer.from(s.slice(3), "base64url");
    for (const at of [0, 12, raw.length - 1]) {
      const bad = Buffer.from(raw);
      bad[at] = bad[at]! ^ 0x01;
      expect(openSharePassword(`v1.${bad.toString("base64url")}`, SHARE, 2), `byte ${at}`).toBeNull();
    }
  });

  it("密钥换过", () => {
    const s = sealed();
    process.env.HMAC_SECRET = "rotated-secret";
    expect(openSharePassword(s, SHARE, 2)).toBeNull();
  });

  it("base64url 写法不规范：末尾多一个字符、多出的位不为零、带填充 → null（合法密文本身能解开）", () => {
    const s = sealed();
    expect(openSharePassword(s, SHARE, 2)).toBe("secret-123");
    const body = s.slice(3);
    for (const extra of ["A", "Q", "_"]) {
      expect(openSharePassword(`${s}${extra}`, SHARE, 2), `末尾加 ${extra}`).toBeNull();
    }
    // 最后一个字符换成同一组 6 位里高位相同、低位不同的写法：解出同样的字节，但不是规范编码
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const rawLen = Buffer.from(body, "base64url").length;
    const padBits = rawLen % 3 === 1 ? 4 : rawLen % 3 === 2 ? 2 : 0;
    expect(padBits).toBeGreaterThan(0);
    const last = alphabet.indexOf(body.slice(-1));
    const sloppy = `v1.${body.slice(0, -1)}${alphabet[last | 1]}`;
    expect(Buffer.from(sloppy.slice(3), "base64url")).toEqual(Buffer.from(body, "base64url"));
    expect(openSharePassword(sloppy, SHARE, 2)).toBeNull();
    expect(openSharePassword(`${s}==`, SHARE, 2)).toBeNull();
  });

  it("格式不认识：没有前缀、别的前缀、非 base64url 字符、太短、空", () => {
    const s = sealed();
    expect(openSharePassword(s.slice(3), SHARE, 2)).toBeNull();
    expect(openSharePassword(`v2.${s.slice(3)}`, SHARE, 2)).toBeNull();
    expect(openSharePassword(`v1.${s.slice(3)}=`, SHARE, 2)).toBeNull();
    expect(openSharePassword(`v1.${s.slice(3, 40)}`, SHARE, 2)).toBeNull();
    expect(openSharePassword("v1.", SHARE, 2)).toBeNull();
    expect(openSharePassword(null, SHARE, 2)).toBeNull();
  });

  it("读取时没有 HMAC_SECRET → null；写入时没有 → 抛错", () => {
    const s = sealed();
    delete process.env.HMAC_SECRET;
    expect(openSharePassword(s, SHARE, 2)).toBeNull();
    expect(() => sealSharePassword("secret-123", SHARE, 1)).toThrow("HMAC_SECRET required");
  });
});
