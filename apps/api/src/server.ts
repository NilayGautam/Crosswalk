import { type ServerType, serve } from "@hono/node-server";
import { anthropicClient } from "./ai/anthropic";
import { KeySealer, KeyStore } from "./ai/keys";
import { createApp } from "./app";
import { createAuth } from "./auth";
import { openConfiguredDatabase } from "./db/client";
import type { Config } from "./env";
import { SessionHub } from "./live";
import { createMailer } from "./mail";

export interface RunningServer {
  url: string;
  close: () => Promise<void>;
}

/** Opens the database, builds the app, and listens. Used by the entry point and the tests. */
export async function startServer(config: Config, dataDir?: string): Promise<RunningServer> {
  const database = await openConfiguredDatabase(config.databaseUrl, dataDir);
  const emailVerification = config.email !== null;
  const auth = createAuth(database.db, {
    ...config,
    mailer: createMailer(config.email, config.mailOutbox),
    emailVerification,
  });
  const hub = new SessionHub();
  const app = createApp({
    db: database.db,
    auth,
    hub,
    keys: new KeyStore(database.db, new KeySealer(config.aiKeySecret)),
    anthropic: (credentials) =>
      anthropicClient(credentials, { baseURL: config.anthropicBaseUrl ?? undefined }),
    openrouter: fetch,
    openrouterKeyUrl: config.openrouterKeyUrl ?? undefined,
    trustedOrigins: config.trustedOrigins,
    googleSignIn: config.google !== null,
    emailVerification,
    publicUrl: config.publicUrl,
    webDist: config.webDist,
  });
  const server: ServerType = await new Promise((resolve) => {
    const listening = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () =>
      resolve(listening),
    );
  });
  return {
    url: `http://localhost:${config.port}`,
    close: async () => {
      hub.closeAll();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        // Open event streams would otherwise keep the server alive forever.
        if ("closeAllConnections" in server) {
          server.closeAllConnections();
        }
      });
      await database.close();
    },
  };
}
