import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { repoState, shareLinks } from "../db/schema";
import { openSharePassword, sealSharePassword } from "./cipher";

/**
 * 分享链接访问密码的写入与取回。
 *
 * 只有仓库项目的项目级链接（挂在 `repo_state.version_id` 系统方案上的那条）存密文；其他链接 `password_cipher` 恒为 NULL。
 * 密文绑定链接号与 `password_version`（cipher.ts），所以每次写入都在同一条语句里同时写哈希、版本号与密文，
 * 版本号写字面值，不写引用本列的表达式。去密码、撤销时清掉密文。
 * 读取时链接号、版本号、有无密码与明文取自同一行。
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Conn = Tx | typeof db;

/** 这个方案是不是仓库项目的系统方案（它上面的链接就是项目级链接）。 */
export async function isRepoProjectShareVersion(versionId: string, conn: Conn = db): Promise<boolean> {
  const rows = await conn
    .select({ projectId: repoState.projectId })
    .from(repoState)
    .where(eq(repoState.versionId, versionId))
    .limit(1);
  return rows.length > 0;
}

/** 新建链接（`password_version` = 1）时要写的密文：项目级链接且带密码才有，否则 null。 */
export async function cipherForNewShare(
  versionId: string,
  shareId: string,
  password: string | null | undefined,
): Promise<string | null> {
  if (!password) return null;
  if (!(await isRepoProjectShareVersion(versionId))) return null;
  return sealSharePassword(password, shareId, 1);
}

export type SetSharePasswordResult = { kind: "ok"; passwordVersion: number } | { kind: "missing" };

/**
 * 设 / 改密码：锁住这条未撤销的链接，版本号 +1，同一条 UPDATE 写入哈希、新版本号与（项目级链接的）密文。
 * `passwordHash` 由调用方在事务外先算好（bcrypt 慢，不占锁）。链接不存在或已撤销 → missing。
 */
export async function setSharePassword(
  shareId: string,
  password: string,
  passwordHash: string,
): Promise<SetSharePasswordResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ versionId: shareLinks.versionId, passwordVersion: shareLinks.passwordVersion })
      .from(shareLinks)
      .where(and(eq(shareLinks.id, shareId), isNull(shareLinks.revokedAt)))
      .for("update");
    if (!row) return { kind: "missing" } as const;
    const next = row.passwordVersion + 1;
    const repoLevel = await isRepoProjectShareVersion(row.versionId, tx);
    await tx
      .update(shareLinks)
      .set({
        passwordHash,
        passwordVersion: next,
        passwordCipher: repoLevel ? sealSharePassword(password, shareId, next) : null,
      })
      .where(and(eq(shareLinks.id, shareId), isNull(shareLinks.revokedAt)));
    return { kind: "ok", passwordVersion: next } as const;
  });
}

/** 去密码：哈希与密文一起清掉，版本号不变（无密码分支不读访客 cookie 的版本）。 */
export async function removeSharePassword(shareId: string): Promise<void> {
  await db
    .update(shareLinks)
    .set({ passwordHash: null, passwordCipher: null })
    .where(and(eq(shareLinks.id, shareId), isNull(shareLinks.revokedAt)));
}

/** 撤销链接：写撤销时间，并清掉密文（撤销的链接不再保留可还原的密码）。 */
export async function revokeShareLink(shareId: string): Promise<void> {
  await db
    .update(shareLinks)
    .set({ revokedAt: new Date(), passwordCipher: null })
    .where(and(eq(shareLinks.id, shareId), isNull(shareLinks.revokedAt)));
}

export type ShareWithPassword = {
  shareId: string;
  hasPassword: boolean;
  /** 改密码 +1，建链接时为 1 */
  passwordVersion: number;
  createdAt: Date;
  /** 解得开的明文；无密码、没有密文（普通链接或存量链接）、解不开为 null */
  password: string | null;
};

/**
 * 某方案上当前有效的链接，连同可取回的访问密码（一条 SELECT）。
 * 明文只能经主站给创建者与现任团队成员的接口返回；其他读取链接的地方用 `getRepoShare`。
 */
export async function getShareWithPassword(versionId: string): Promise<ShareWithPassword | null> {
  const [row] = await db
    .select({
      id: shareLinks.id,
      passwordHash: shareLinks.passwordHash,
      passwordVersion: shareLinks.passwordVersion,
      passwordCipher: shareLinks.passwordCipher,
      createdAt: shareLinks.createdAt,
    })
    .from(shareLinks)
    .where(and(eq(shareLinks.versionId, versionId), isNull(shareLinks.revokedAt)))
    .limit(1);
  if (!row) return null;
  const hasPassword = row.passwordHash !== null;
  return {
    shareId: row.id,
    hasPassword,
    passwordVersion: row.passwordVersion,
    createdAt: row.createdAt,
    password: hasPassword ? openSharePassword(row.passwordCipher, row.id, row.passwordVersion) : null,
  };
}
