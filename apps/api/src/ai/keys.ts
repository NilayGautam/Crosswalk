import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { aiKey } from "../db/schema";

/** Providers a user can add a key for. Only Anthropic is used in v2, by the chat. */
export const AI_PROVIDERS = ["anthropic", "openai", "typesafe"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export function isProvider(value: string): value is AiProvider {
  return (AI_PROVIDERS as readonly string[]).includes(value);
}

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;

/**
 * Seals and opens AI keys. The secret lives outside the database (in the
 * server's data folder or an environment variable), so a copy of the database
 * alone does not reveal any key.
 */
export class KeySealer {
  private readonly secret: Buffer;

  constructor(secret: string) {
    const decoded = Buffer.from(secret, "base64url");
    if (decoded.length !== 32) {
      throw new Error("The AI key secret must be 32 bytes, base64url encoded.");
    }
    this.secret = decoded;
  }

  /** The user and provider are bound into the seal, so a sealed key cannot be moved to another row. */
  seal(plain: string, userId: string, provider: AiProvider): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.secret, iv);
    cipher.setAAD(Buffer.from(`${userId}:${provider}`));
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
  }

  open(sealed: string, userId: string, provider: AiProvider): string {
    const [iv, tag, body] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
    if (iv === undefined || tag === undefined || body === undefined) {
      throw new Error("A stored AI key is damaged.");
    }
    const decipher = createDecipheriv(ALGORITHM, this.secret, iv);
    decipher.setAAD(Buffer.from(`${userId}:${provider}`));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  }
}

export interface StoredKeySummary {
  provider: AiProvider;
  /** The last four characters, so the user can tell keys apart. Never more. */
  last4: string;
  addedAt: string;
}

export class KeyStore {
  constructor(
    private readonly db: Database,
    private readonly sealer: KeySealer,
  ) {}

  async list(userId: string): Promise<StoredKeySummary[]> {
    const rows = await this.db
      .select({ provider: aiKey.provider, last4: aiKey.last4, updatedAt: aiKey.updatedAt })
      .from(aiKey)
      .where(eq(aiKey.userId, userId))
      .orderBy(asc(aiKey.provider));
    return rows.map((row) => ({
      provider: row.provider,
      last4: row.last4,
      addedAt: row.updatedAt.toISOString(),
    }));
  }

  async put(userId: string, provider: AiProvider, key: string): Promise<StoredKeySummary> {
    const now = new Date();
    const sealed = this.sealer.seal(key, userId, provider);
    const last4 = key.slice(-4);
    await this.db
      .insert(aiKey)
      .values({ userId, provider, sealed, last4, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [aiKey.userId, aiKey.provider],
        set: { sealed, last4, updatedAt: now },
      });
    return { provider, last4, addedAt: now.toISOString() };
  }

  async remove(userId: string, provider: AiProvider): Promise<boolean> {
    const deleted = await this.db
      .delete(aiKey)
      .where(and(eq(aiKey.userId, userId), eq(aiKey.provider, provider)))
      .returning({ provider: aiKey.provider });
    return deleted.length > 0;
  }

  /** The plain key, for a call made on the user's behalf. Never sent to a browser. */
  async get(userId: string, provider: AiProvider): Promise<string | null> {
    const rows = await this.db
      .select({ sealed: aiKey.sealed })
      .from(aiKey)
      .where(and(eq(aiKey.userId, userId), eq(aiKey.provider, provider)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : this.sealer.open(row.sealed, userId, provider);
  }
}
