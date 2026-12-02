"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { onlineApi } from "@/lib/api-online";
import {
  explainSendError,
  MIN_PASSWORD,
  newPasswordProblem,
  resetLinkFailed,
  verifyEmailPath,
  verifyLinkProblem,
  withNext,
} from "@/lib/auth-flow";
import { safeNextPath } from "@/lib/format";
import { useSession } from "@/lib/session";
import { AuthPanel } from "./auth-panel";
import { Button, buttonClass, Field, Notice, Problem } from "./ui";

function BackToLogIn({ next }: { next?: string }) {
  return (
    <Link
      href={next === undefined ? "/login/" : withNext("/login/", next)}
      className="link font-medium"
    >
      Back to log in
    </Link>
  );
}

/** An email field and a button that asks for an email, shared by the pages that send a link. */
function EmailRequest({
  label,
  busyLabel,
  send,
  onSent,
}: {
  label: string;
  busyLabel: string;
  send: (email: string) => Promise<unknown>;
  onSent: (email: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    const address = email.trim();
    try {
      await send(address);
      onSent(address);
    } catch (error) {
      setProblem(explainSendError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {problem !== null && <Problem>{problem}</Problem>}
      <Field
        id="email"
        label="Email"
        type="email"
        autoComplete="email"
        inputMode="email"
        required
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <Button type="submit" kind="primary" busy={busy} busyLabel={busyLabel} className="min-h-11">
        {label}
      </Button>
    </form>
  );
}

/**
 * Where a confirmation link lands. The server has already confirmed the
 * address and signed the person in, so this page goes on to where they were
 * going, or says why the link did not work and offers a new one.
 */
export function VerifyEmail() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const error = params.get("error");
  const { state } = useSession();
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    if (error === null && state.status === "signed-in") {
      router.replace(next);
    }
  }, [error, state.status, next, router]);

  if (error !== null) {
    return (
      <AuthPanel title="Confirm your email" footer={<BackToLogIn next={next} />}>
        <Problem>{verifyLinkProblem(error)}</Problem>
        {sentTo === null ? (
          <>
            <p className="text-sm text-mute">Type your email to get a new link.</p>
            <EmailRequest
              label="Send a new link"
              busyLabel="Sending"
              send={(email) => onlineApi.sendVerificationEmail(email, verifyEmailPath(next))}
              onSent={setSentTo}
            />
          </>
        ) : (
          <Notice>
            If {sentTo} has an account waiting to be confirmed, we sent a new link to it.
          </Notice>
        )}
      </AuthPanel>
    );
  }

  if (state.status === "signed-out") {
    // A link opened a second time confirms nothing new and signs no one in.
    return (
      <AuthPanel title="Email confirmed">
        <p>Your email address is confirmed. Log in to carry on.</p>
        <Link href={withNext("/login/", next)} className={`${buttonClass("primary")} min-h-11`}>
          Log in
        </Link>
      </AuthPanel>
    );
  }

  return (
    <AuthPanel title="Email confirmed">
      {state.status === "error" ? (
        <Problem>{state.message}</Problem>
      ) : (
        <p role="status">Your email address is confirmed. Opening Crosswalk.</p>
      )}
    </AuthPanel>
  );
}

/** Asks for a password reset link, and answers the same whether or not the address has an account. */
export function ForgotPassword() {
  const [sentTo, setSentTo] = useState<string | null>(null);

  if (sentTo !== null) {
    return (
      <AuthPanel title="Check your email" footer={<BackToLogIn />}>
        <p>
          If there is a Crosswalk account for{" "}
          <strong className="font-semibold wrap-anywhere">{sentTo}</strong>, we sent it a link to
          choose a new password.
        </p>
        <p className="text-sm text-mute">
          The link works for one hour. If it has not arrived in a few minutes, look in your spam
          folder.
        </p>
        <button
          type="button"
          onClick={() => setSentTo(null)}
          className="link self-start text-sm font-medium"
        >
          Use a different email
        </button>
      </AuthPanel>
    );
  }

  return (
    <AuthPanel title="Reset your password" footer={<BackToLogIn />}>
      <p className="text-sm text-mute">
        Type the email you log in with. We send a link to choose a new password.
      </p>
      <EmailRequest
        label="Send the link"
        busyLabel="Sending"
        send={(email) => onlineApi.requestPasswordReset(email)}
        onSent={setSentTo}
      />
    </AuthPanel>
  );
}

function LinkNoLongerWorks() {
  return (
    <AuthPanel title="Reset your password" footer={<BackToLogIn />}>
      <Problem>
        This reset link no longer works. A link works once, for one hour after it was sent.
      </Problem>
      <Link href="/forgot-password/" className={`${buttonClass("primary")} min-h-11`}>
        Send a new link
      </Link>
    </AuthPanel>
  );
}

/** Where a reset link lands: the new password, typed twice. */
export function ResetPassword() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get("token");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  if (token === null || token === "" || params.get("error") !== null || expired) {
    return <LinkNoLongerWorks />;
  }
  const resetToken = token;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProblem(null);
    const checked = newPasswordProblem(password, again);
    setFieldError(checked);
    if (checked !== null) {
      return;
    }
    setBusy(true);
    try {
      await onlineApi.resetPassword(resetToken, password);
      // Every session was ended with the old password, so the new one is used to log in.
      router.replace("/login/?reset=done");
    } catch (error) {
      if (resetLinkFailed(error)) {
        setExpired(true);
      } else {
        setProblem(explainSendError(error));
      }
      setBusy(false);
    }
  }

  return (
    <AuthPanel title="Choose a new password" footer={<BackToLogIn />}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {problem !== null && <Problem>{problem}</Problem>}
        <Field
          id="new-password"
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          hint={`At least ${MIN_PASSWORD} characters.`}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <Field
          id="new-password-again"
          label="Type it again"
          type="password"
          autoComplete="new-password"
          required
          error={fieldError}
          value={again}
          onChange={(event) => setAgain(event.target.value)}
        />
        <Button
          type="submit"
          kind="primary"
          busy={busy}
          busyLabel="Saving"
          className="mt-1 min-h-11"
        >
          Save the new password
        </Button>
        <p className="text-sm text-mute">
          Every browser and linked computer is signed out, and you log in again with the new
          password.
        </p>
      </form>
    </AuthPanel>
  );
}
