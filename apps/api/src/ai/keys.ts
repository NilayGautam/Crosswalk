import type { AiKeySummary, AiProvider } from "@crosswalk/contract/ai";
import { and, asc, eq } from "drizzle-orm";
import { fromBase64Url, randomBytes, toBase64Url } from "../bytes";
import type { Database } from "../db/client";
import { aiKey } from "../db/schema";
import type { AnthropicCredentials } from "./anthropic";

const IV_BYTES = 12;
/** The full 16-byte GCM tag, pinned so a sealed key with a cut-down tag is never opened. */
const TAG_BYTES = 16;
const DAMAGED = "A stored AI key is damaged.";

/**
 * Seals and opens AI keys with AES-256-GCM, through Web Crypto. The secret is
 * a Worker secret, kept outside the database, so a copy of the database alone
 * does not reveal any key.
 *
 * A sealed key is three base64url parts joined by dots: the IV, the tag, and
 * the body. That is the form the Node server wrote, so every key sealed there
 * opens here with the same secret.
 */
export class KeySealer {
  private readonly secret: ReturnType<typeof crypto.subtle.importKey>;

  constructor(secret: string) {
    const decoded = fromBase64Url(secret);
    if (decoded?.length !== 32) {
      throw new Error("The AI key secret must be 32 bytes, base64url encoded.");
    }
    this.secret = crypto.subtle.importKey("raw", decoded, "AES-GCM", false, ["encrypt", "decrypt"]);
  }

  /** The user and provider are bound into the seal, so a sealed key cannot be moved to another row. */
  async seal(plain: string, userId: string, provider: AiProvider): Promise<string> {
    const iv = randomBytes(IV_BYTES);
    // Web Crypto gives the body with the tag after it.
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        this.algorithm(iv, userId, provider),
        await this.secret,
        new TextEncoder().encode(plain),
      ),
    );
    const body = sealed.subarray(0, sealed.length - TAG_BYTES);
    const tag = sealed.subarray(sealed.length - TAG_BYTES);
    return [iv, tag, body].map(toBase64Url).join(".");
  }

  async open(sealed: string, userId: string, provider: AiProvider): Promise<string> {
    const parts = sealed.split(".");
    const [iv, tag, body] = parts.map(fromBase64Url);
    if (
      parts.length !== 3 ||
      iv?.length !== IV_BYTES ||
      tag?.length !== TAG_BYTES ||
      body === undefined ||
      body === null
    ) {
      throw new Error(DAMAGED);
    }
    const joined = new Uint8Array(body.length + tag.length);
    joined.set(body);
    joined.set(tag, body.length);
    try {
      const plain = await crypto.subtle.decrypt(
        this.algorithm(iv, userId, provider),
        await this.secret,
        joined,
      );
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(plain);
    } catch {
      throw new Error(DAMAGED);
    }
  }

  private algorithm(iv: Uint8Array<ArrayBuffer>, userId: string, provider: AiProvider) {
    return {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(`${userId}:${provider}`),
      tagLength: TAG_BYTES * 8,
    };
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
    const sealed = await this.sealer.seal(apiKey, userId, provider);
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
      : {
          apiKey: await this.sealer.open(row.sealed, userId, provider),
          workspaceId: row.workspaceId,
        };
  }
}
