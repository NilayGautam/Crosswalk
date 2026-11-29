import { ApiError } from "./api";
import { SIGNED_IN_HOME } from "./format";

export const MIN_PASSWORD = 8;

/** The page a confirmation link lands on, which then goes on to where the person was going. */
export function verifyEmailPath(next: string): string {
  return next === SIGNED_IN_HOME
    ? "/verify-email/"
    : `/verify-email/?next=${encodeURIComponent(next)}`;
}

/** A page's address with the place to go after signing in kept on it. */
export function withNext(path: string, next: string): string {
  return next === SIGNED_IN_HOME ? path : `${path}?next=${encodeURIComponent(next)}`;
}

/** The code the auth server gave a refusal, such as EMAIL_NOT_VERIFIED. */
export function errorCode(error: unknown): string | null {
  if (!(error instanceof ApiError) || typeof error.body !== "object" || error.body === null) {
    return null;
  }
  const code = (error.body as Record<string, unknown>).code;
  return typeof code === "string" ? code : null;
}

/** Whether a log in was refused only because the address is not confirmed yet. */
export function needsVerification(error: unknown): boolean {
  return errorCode(error) === "EMAIL_NOT_VERIFIED";
}

/** Says why a log in or a sign up failed, and what to do about it. */
export function explainAuthError(error: unknown, signingUp: boolean): string {
  if (!(error instanceof ApiError)) {
    return "Something went wrong. Try again.";
  }
  if (error.status === 0) {
    return error.message;
  }
  if (error.status === 429) {
    return "There were several tries in a short time. Wait a minute and try again.";
  }
  if (!signingUp && error.status === 401) {
    return "That email and password do not match an account. Check both and try again.";
  }
  if (signingUp && /exist|already/i.test(error.message)) {
    return "There is already an account for that email. Log in instead.";
  }
  if (/email/i.test(error.message)) {
    return "That does not look like an email address.";
  }
  return error.message;
}

/** Says why an email could not be asked for. */
export function explainSendError(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return "Several emails were asked for in the last minute. Wait a minute and try again.";
  }
  if (error instanceof ApiError && error.status === 0) {
    return error.message;
  }
  if (error instanceof ApiError && /email/i.test(error.message)) {
    return "That does not look like an email address.";
  }
  return "The email could not be sent. Try again in a moment.";
}

/** Whether a reset failed because its link no longer works, rather than for the password. */
export function resetLinkFailed(error: unknown): boolean {
  const code = errorCode(error);
  return code === "INVALID_TOKEN" || code === "USER_NOT_FOUND";
}

/** Checks two typed passwords before they are sent, or answers null when they will do. */
export function newPasswordProblem(password: string, again: string): string | null {
  if (password.length < MIN_PASSWORD) {
    return `Use at least ${MIN_PASSWORD} characters.`;
  }
  if (password !== again) {
    return "The two passwords do not match.";
  }
  return null;
}

/** Says why a confirmation link did not work, from the code it came back with. */
export function verifyLinkProblem(code: string): string {
  if (code === "TOKEN_EXPIRED") {
    return "This confirmation link has expired. A link works for one day.";
  }
  if (code === "USER_NOT_FOUND") {
    return "The account this link was for no longer exists. Create the account again.";
  }
  return "This confirmation link does not work. It may be cut short or changed. Open the link from the newest email, or ask for a new one.";
}
