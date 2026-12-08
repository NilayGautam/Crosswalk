import { CLI_CLIENT_ID } from "@crosswalk/contract";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, deviceAuthorization } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import type { Database } from "./db/client";
import * as schema from "./db/schema";
import {
  existingAccountEmail,
  type Mailer,
  resetPasswordEmail,
  sendInBackground,
  verificationEmail,
} from "./mail";

/** How long a password reset link works: one hour. */
export const RESET_LINK_SECONDS = 60 * 60;
/** How long an email confirmation link works: one day. */
export const VERIFY_LINK_SECONDS = 60 * 60 * 24;

export interface AuthSettings {
  publicUrl: string;
  trustedOrigins: string[];
  secret: string;
  google: { clientId: string; clientSecret: string } | null;
  /** Sends the confirmation and password reset emails. */
  mailer: Mailer;
  /**
   * Whether a new account must confirm its email before it can log in. On
   * only where email really leaves the server, so a laptop keeps signing a
   * new account in right away.
   */
  emailVerification: boolean;
  /** Keeps the server going until this is done, after the answer has been sent. */
  background?: (work: Promise<unknown>) => void;
}

export function createAuth(db: Database, settings: AuthSettings) {
  return betterAuth({
    appName: "Crosswalk",
    baseURL: settings.publicUrl,
    basePath: "/api/auth",
    secret: settings.secret,
    trustedOrigins: settings.trustedOrigins,
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      // Without verification a new account is signed in right away. With it,
      // the confirmation link signs the person in instead.
      autoSignIn: !settings.emailVerification,
      requireEmailVerification: settings.emailVerification,
      resetPasswordTokenExpiresIn: RESET_LINK_SECONDS,
      // A new password is for when the old one may be known, so every
      // browser and linked computer signs in again.
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        // The link opens the web app's page, which sends the token back with the new password.
        const url = `${settings.publicUrl}/reset-password/?token=${encodeURIComponent(token)}`;
        sendInBackground(settings.mailer, resetPasswordEmail(user.email, url), settings.background);
      },
      onPasswordReset: async ({ user }) => {
        // The link reached the address, which confirms it as well as a confirmation link would.
        if (!user.emailVerified) {
          await db
            .update(schema.user)
            .set({ emailVerified: true })
            .where(eq(schema.user.id, user.id));
        }
      },
      onExistingUserSignUp: async ({ user }) => {
        // Sign up answers the same whether or not the address has an account,
        // so the owner of one is told by email instead.
        sendInBackground(
          settings.mailer,
          existingAccountEmail(user.email, `${settings.publicUrl}/login/`),
          settings.background,
        );
      },
    },
    emailVerification: {
      sendOnSignUp: settings.emailVerification,
      autoSignInAfterVerification: true,
      expiresIn: VERIFY_LINK_SECONDS,
      sendVerificationEmail: async ({ user, url }) => {
        sendInBackground(settings.mailer, verificationEmail(user.email, url), settings.background);
      },
    },
    socialProviders: settings.google
      ? {
          google: {
            clientId: settings.google.clientId,
            clientSecret: settings.google.clientSecret,
          },
        }
      : {},
    account: {
      accountLinking: {
        // Google verifies the address, so the same email is the same account.
        enabled: true,
        trustedProviders: ["google"],
      },
    },
    session: {
      // A linked CLI stays linked for 90 days of use, and each use renews it.
      expiresIn: 60 * 60 * 24 * 90,
      updateAge: 60 * 60 * 24,
    },
    plugins: [
      bearer(),
      deviceAuthorization({
        expiresIn: "10m",
        interval: "2s",
        verificationUri: "/device",
        validateClient: (clientId) => clientId === CLI_CLIENT_ID,
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
