import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { AiKeySummary, AiProvider } from "@crosswalk/contract/ai";
import { and, asc, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { aiKey } from "../db/schema";
import type { AnthropicCredentials } from "./anthropic";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
/** The full 16-byte GCM tag, pinned so a sealed key with a cut-down tag is never opened. */
const TAG_BYTES = 16;

/**
 * Seals and opens AI keys. The secret lives outside the database, in the
 * server's data folder, so a copy of the database alone does not reveal any key.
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
    const cipher = createCipheriv(ALGORITHM, this.secret, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(`${userId}:${provider}`));
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
  }

  open(sealed: string, userId: string, provider: AiProvider): string {
    const [iv, tag, body] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
    if (
      iv?.length !== IV_BYTES ||
      tag?.length !== TAG_BYTES ||
      body === undefined ||
      sealed.split(".").length !== 3
    ) {
      throw new Error("A stored AI key is damaged.");
    }
    const decipher = createDecipheriv(ALGORITHM, this.secret, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(`${userId}:${provider}`));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  }
}

export class KeyStore {
  constructor(
    private readonly db: Database,
    private readonly sealer: KeySealer,
  ) {}

  async list(userId: string): Promise<AiKeySummary[]> {
    const rows = await this.db
      .select({
        provider: aiKey.provider,
        last4: aiKey.last4,
        workspaceId: aiKey.workspaceId,
        updatedAt: aiKey.updatedAt,
      })
      .from(aiKey)
      .where(eq(aiKey.userId, userId))
      .orderBy(asc(aiKey.provider));
    return rows.map((row) => ({
      provider: row.provider,
      last4: row.last4,
      workspaceId: row.workspaceId,
      addedAt: row.updatedAt.toISOString(),
    }));
  }

  /** Keeps a key, sealed, with the workspace it is used in, which is kept beside it in the clear. */
  async put(
    userId: string,
    provider: AiProvider,
    { apiKey, workspaceId }: AnthropicCredentials,
  ): Promise<AiKeySummary> {
    const now = new Date();
    const sealed = this.sealer.seal(apiKey, userId, provider);
    const last4 = apiKey.slice(-4);
    await this.db
      .insert(aiKey)
      .values({ userId, provider, sealed, last4, workspaceId, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [aiKey.userId, aiKey.provider],
        set: { sealed, last4, workspaceId, updatedAt: now },
      });
    return { provider, last4, workspaceId, addedAt: now.toISOString() };
  }

  async remove(userId: string, provider: AiProvider): Promise<boolean> {
    const deleted = await this.db
      .delete(aiKey)
      .where(and(eq(aiKey.userId, userId), eq(aiKey.provider, provider)))
      .returning({ provider: aiKey.provider });
    return deleted.length > 0;
  }

  /** The plain key and its workspace, for a call made on the user's behalf. Never sent to a browser. */
  async get(userId: string, provider: AiProvider): Promise<AnthropicCredentials | null> {
    const rows = await this.db
      .select({ sealed: aiKey.sealed, workspaceId: aiKey.workspaceId })
      .from(aiKey)
      .where(and(eq(aiKey.userId, userId), eq(aiKey.provider, provider)))
      .limit(1);
    const row = rows[0];
    return row === undefined
      ? null
      : { apiKey: this.sealer.open(row.sealed, userId, provider), workspaceId: row.workspaceId };
  }
}
