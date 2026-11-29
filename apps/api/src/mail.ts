import { appendFileSync } from "node:fs";
import { EmailClient, KnownEmailSendStatus } from "@azure/communication-email";

/** One email, with a plain text part and a minimal HTML part saying the same. */
export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(email: Email): Promise<void>;
}

/** The email settings of a hosted server. */
export interface EmailSettings {
  /** The Azure Communication Services connection string. */
  connection: string;
  /** The address the email comes from, on a domain the service has verified. */
  from: string;
}

/** Sends email through Azure Communication Services, and waits until the service has sent it. */
export class AzureMailer implements Mailer {
  private readonly client: EmailClient;

  constructor(private readonly settings: EmailSettings) {
    this.client = new EmailClient(settings.connection);
  }

  async send(email: Email): Promise<void> {
    const poller = await this.client.beginSend({
      senderAddress: this.settings.from,
      recipients: { to: [{ address: email.to }] },
      content: { subject: email.subject, plainText: email.text, html: email.html },
      // A confirmation link must reach the person as written, not rewritten to count clicks.
      disableUserEngagementTracking: true,
    });
    const result = await poller.pollUntilDone();
    if (result.status !== KnownEmailSendStatus.Succeeded) {
      throw new Error(
        `The email service answered ${result.status} (${result.error?.code ?? "no code"}).`,
      );
    }
  }
}

/**
 * Prints each email to the server's console instead of sending it, so that on
 * a laptop the person running Crosswalk can still open the link.
 */
export class LoggingMailer implements Mailer {
  /** With a file, each email is also added to it as one line of JSON, for the end-to-end tests to read. */
  constructor(private readonly outbox: string | null = null) {}

  async send(email: Email): Promise<void> {
    console.log(`\nAn email to ${email.to} was not sent, because no email service is set up.`);
    console.log(`Subject: ${email.subject}\n\n${email.text}\n`);
    if (this.outbox !== null) {
      appendFileSync(this.outbox, `${JSON.stringify(email)}\n`);
    }
  }
}

/** The mailer the settings call for: Azure when hosted, the console otherwise. */
export function createMailer(settings: EmailSettings | null, outbox: string | null = null): Mailer {
  return settings === null ? new LoggingMailer(outbox) : new AzureMailer(settings);
}

/**
 * Sends an email without making the request that asked for it wait. Waiting
 * would also take longer for an address that has an account than for one
 * that has not, which tells a stranger which addresses do.
 */
export function sendInBackground(mailer: Mailer, email: Email): void {
  mailer.send(email).catch((error: unknown) => {
    // The message may quote the address, which stays out of the logs.
    const kind = error instanceof Error ? error.name : typeof error;
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? ` ${String(error.code)}`
        : "";
    console.error(`An email with the subject "${email.subject}" was not sent: ${kind}${code}`);
  });
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Lays out paragraphs as a plain email with one link in it. */
function compose(
  to: string,
  subject: string,
  parts: { before: string[]; link: { label: string; url: string }; after: string[] },
): Email {
  const text = [...parts.before, parts.link.url, ...parts.after].join("\n\n");
  const paragraph = (line: string) => `<p>${escapeHtml(line)}</p>`;
  const url = escapeHtml(parts.link.url);
  const html = [
    '<div style="font-family: sans-serif; font-size: 15px; line-height: 1.5; color: #1b1b1b;">',
    ...parts.before.map(paragraph),
    `<p><a href="${url}" style="color: #1b1b1b; font-weight: 600;">${escapeHtml(parts.link.label)}</a></p>`,
    `<p style="color: #5f646b; font-size: 13px;">Or copy this address into your browser:<br>${url}</p>`,
    ...parts.after.map(paragraph),
    "</div>",
  ].join("\n");
  return { to, subject, text, html };
}

export function verificationEmail(to: string, url: string): Email {
  return compose(to, "Confirm your email for Crosswalk", {
    before: [
      "Open this link to confirm your email address and finish making your Crosswalk account.",
    ],
    link: { label: "Confirm your email", url },
    after: [
      "The link works for one day.",
      "If you did not make a Crosswalk account, you can ignore this email. No account is used until the address is confirmed.",
    ],
  });
}

export function resetPasswordEmail(to: string, url: string): Email {
  return compose(to, "Reset your Crosswalk password", {
    before: ["Open this link to choose a new password for your Crosswalk account."],
    link: { label: "Choose a new password", url },
    after: [
      "The link works for one hour, and only once.",
      "If you did not ask to reset your password, you can ignore this email. Your password stays as it is.",
    ],
  });
}

/** Sent to an address that already has an account when someone signs up with it again. */
export function existingAccountEmail(to: string, loginUrl: string): Email {
  return compose(to, "You already have a Crosswalk account", {
    before: [
      "Someone tried to make a Crosswalk account with this email address, but it already has one.",
      "To get in, log in. If you do not remember the password, choose Forgot your password on the log in page.",
    ],
    link: { label: "Log in to Crosswalk", url: loginUrl },
    after: [
      "If this was not you, you can ignore this email. Nothing about your account was changed.",
    ],
  });
}
