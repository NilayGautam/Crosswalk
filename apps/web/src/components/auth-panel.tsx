import type { ReactNode } from "react";
import { Logo } from "./logo";

/**
 * The centred panel the pages for getting into an account share: log in, sign
 * up, and the email confirmation and password reset pages.
 */
export function AuthPanel({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  /** A line under the panel, such as a link to the other way in. */
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-dvh place-items-center px-4 py-12">
      <main className="w-full max-w-sm">
        <p>
          <Logo />
        </p>
        <div className="mt-4 border border-ink bg-leaf">
          <h1 className="double-rule px-6 pt-5 pb-4 text-xl font-bold tracking-tight">{title}</h1>
          <div className="flex flex-col gap-4 px-6 py-6">{children}</div>
        </div>
        {footer !== undefined && <p className="mt-5 text-sm text-mute">{footer}</p>}
      </main>
    </div>
  );
}
