"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { onlineApi } from "@/lib/api-online";
import {
  explainAuthError,
  explainSendError,
  MIN_PASSWORD,
  needsVerification,
  verifyEmailPath,
  withNext,
} from "@/lib/auth-flow";
import { safeNextPath } from "@/lib/format";
import { useSession } from "@/lib/session";
import { AuthPanel } from "./auth-panel";
import { Button, Field, Notice, Problem } from "./ui";

function GoogleMark() {
  return (
    <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"
      />
    </svg>
  );
}

/** Sends the confirmation link again, and says how that went. */
function useResend(email: string, next: string) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function resend() {
    setBusy(true);
    setSent(false);
    setProblem(null);
    try {
      await onlineApi.sendVerificationEmail(email, verifyEmailPath(next));
      setSent(true);
    } catch (error) {
      setProblem(explainSendError(error));
    } finally {
      setBusy(false);
    }
  }

  return { busy, sent, problem, resend };
}

/** What sign up shows once the account is made and its address must be confirmed. */
function CheckEmail({
  email,
  next,
  onDifferentEmail,
}: {
  email: string;
  next: string;
  onDifferentEmail: () => void;
}) {
  const { busy, sent, problem, resend } = useResend(email, next);
  return (
    <AuthPanel
      title="Check your email"
      footer={
        <>
          Already confirmed?{" "}
          <Link href={withNext("/login/", next)} className="link font-medium">
            Log in
          </Link>
        </>
      }
    >
      <p>
        We sent a link to <strong className="font-semibold wrap-anywhere">{email}</strong>. Open it
        to confirm your address, and you are signed in.
      </p>
      <p className="text-sm text-mute">
        The link works for one day. If it has not arrived in a few minutes, look in your spam
        folder.
      </p>
      {sent && <Notice>We sent another link. Use the newest one.</Notice>}
      {problem !== null && <Problem>{problem}</Problem>}
      <div className="flex flex-col gap-2">
        <Button busy={busy} busyLabel="Sending" onClick={() => void resend()} className="min-h-11">
          Send the link again
        </Button>
        <button
          type="button"
          onClick={onDifferentEmail}
          className="link self-start text-sm font-medium"
        >
          Use a different email
        </button>
      </div>
    </AuthPanel>
  );
}

/** What log in shows when the password was right but the address is not confirmed yet. */
function Unconfirmed({ email, next }: { email: string; next: string }) {
  const { busy, sent, problem, resend } = useResend(email, next);
  return (
    <div className="flex flex-col gap-3">
      <Problem>
        Confirm your email before you log in. We sent a link to {email} when you made the account.
      </Problem>
      {sent && <Notice>We sent a new link. Open it to confirm your address and log in.</Notice>}
      {problem !== null && <Problem>{problem}</Problem>}
      <Button busy={busy} busyLabel="Sending" onClick={() => void resend()} className="self-start">
        Send the link again
      </Button>
    </div>
  );
}

/** Log in and sign up share one form. Sign up adds a name and stricter checks. */
export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const passwordChanged = mode === "login" && params.get("reset") === "done";
  const { state, refresh } = useSession();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [google, setGoogle] = useState(false);
  const [verification, setVerification] = useState(false);
  /** The address a confirmation link was sent to after sign up. */
  const [checkEmail, setCheckEmail] = useState<string | null>(null);
  /** The address log in refused until it is confirmed. */
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  const [changingEmail, setChangingEmail] = useState(false);
  const signingUp = mode === "signup";

  useEffect(() => {
    let current = true;
    onlineApi
      .config()
      .then((config) => {
        if (current) {
          setGoogle(config.googleSignIn);
          setVerification(config.emailVerification);
        }
      })
      .catch(() => {
        // Without the config the Google button simply stays hidden.
      });
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (state.status === "signed-in") {
      router.replace(next);
    }
  }, [state.status, next, router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProblem(null);
    setPasswordError(null);
    setUnconfirmed(null);
    if (signingUp && password.length < MIN_PASSWORD) {
      setPasswordError(`Use at least ${MIN_PASSWORD} characters.`);
      return;
    }
    setBusy(true);
    const address = email.trim();
    try {
      if (signingUp) {
        const created = await onlineApi.signUp(
          name.trim(),
          address,
          password,
          verifyEmailPath(next),
        );
        if (created.token === null) {
          // The account waits for its address to be confirmed before anyone is signed in.
          setCheckEmail(address);
          return;
        }
      } else {
        await onlineApi.signIn(address, password);
      }
      await refresh();
    } catch (error) {
      if (!signingUp && needsVerification(error)) {
        setUnconfirmed(address);
      } else {
        setProblem(explainAuthError(error, signingUp));
      }
    } finally {
      setBusy(false);
    }
  }

  async function continueWithGoogle() {
    setProblem(null);
    setBusy(true);
    try {
      window.location.assign(await onlineApi.googleSignInUrl(next));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Google sign-in did not start.");
      setBusy(false);
    }
  }

  if (checkEmail !== null) {
    return (
      <CheckEmail
        email={checkEmail}
        next={next}
        onDifferentEmail={() => {
          setCheckEmail(null);
          setEmail("");
          setChangingEmail(true);
        }}
      />
    );
  }

  const other = signingUp ? "/login/" : "/signup/";

  return (
    <AuthPanel
      title={signingUp ? "Create your account" : "Log in"}
      footer={
        <>
          {signingUp ? "Already have an account? " : "New to Crosswalk? "}
          <Link href={withNext(other, next)} className="link font-medium">
            {signingUp ? "Log in" : "Create an account"}
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate={false}>
        {passwordChanged && problem === null && unconfirmed === null && (
          <Notice>Your password was changed. Log in with the new one.</Notice>
        )}
        {problem !== null && <Problem>{problem}</Problem>}
        {unconfirmed !== null && <Unconfirmed email={unconfirmed} next={next} />}
        {signingUp && (
          <Field
            id="name"
            label="Name"
            autoComplete="name"
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
        <Field
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          // Coming back to type another address puts the cursor in this field.
          autoFocus={changingEmail}
          hint={signingUp && verification ? "We send a link to confirm it." : undefined}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <div className="flex flex-col gap-1.5">
          <Field
            id="password"
            label="Password"
            type="password"
            autoComplete={signingUp ? "new-password" : "current-password"}
            required
            hint={signingUp ? `At least ${MIN_PASSWORD} characters.` : undefined}
            error={passwordError}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          {!signingUp && (
            <Link href="/forgot-password/" className="link self-start text-sm">
              Forgot your password?
            </Link>
          )}
        </div>
        <Button
          type="submit"
          kind="primary"
          busy={busy}
          busyLabel={signingUp ? "Creating account" : "Logging in"}
          className="mt-1 min-h-11"
        >
          {signingUp ? "Create account" : "Log in"}
        </Button>
        {google && (
          <Button onClick={continueWithGoogle} disabled={busy} className="min-h-11">
            <GoogleMark />
            Continue with Google
          </Button>
        )}
      </form>
    </AuthPanel>
  );
}
