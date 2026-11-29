import type { ButtonHTMLAttributes, ReactNode } from "react";

/** The colour of a match palette slot, as a CSS value. */
export function matchColor(slot: number): string {
  return `var(--color-match-${slot})`;
}

export type ChipKind =
  | { kind: "match"; number: number; color: number; proposed?: boolean }
  | { kind: "main" }
  | { kind: "formula" }
  | { kind: "missing" };

/**
 * The square tag an output column and a match line wear: the match's number
 * on Leaf, ruled in its colour. A main-dataset column wears a neutral one and
 * a formula column an equals sign.
 */
export function Chip({ chip, label }: { chip: ChipKind; label: string }) {
  const base =
    "inline-grid h-5 min-w-6 shrink-0 place-items-center border-2 bg-leaf px-1 text-xs leading-none font-bold text-ink";
  if (chip.kind === "match") {
    return (
      <span
        className={`${base} ${chip.proposed ? "border-dashed" : ""}`}
        style={{ borderColor: matchColor(chip.color) }}
        role="img"
        aria-label={label}
      >
        <span aria-hidden="true">{chip.number}</span>
      </span>
    );
  }
  const text = chip.kind === "formula" ? "=" : chip.kind === "missing" ? "?" : "";
  return (
    <span
      className={`${base} ${chip.kind === "missing" ? "border-rubric" : "border-hair"}`}
      role="img"
      aria-label={label}
    >
      <span aria-hidden="true">{text}</span>
    </span>
  );
}

const SMALL =
  "inline-flex h-7 items-center justify-center border px-2.5 text-xs font-semibold transition-colors duration-150 disabled:opacity-55";

/** The 28px button used inside rows and small panels. */
export function SmallButton({
  tone = "secondary",
  className = "",
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "secondary" | "primary" | "danger" }) {
  const tones = {
    secondary: "border-ink bg-leaf text-ink hover:bg-wash active:bg-hair",
    primary: "border-ink bg-ink text-leaf hover:bg-[#3a3a3a]",
    danger: "border-rubric bg-rubric text-leaf hover:bg-rubric-deep",
  };
  return <button type={type} className={`${SMALL} ${tones[tone]} ${className}`} {...rest} />;
}

/** A square 28px button holding one drawn icon. */
export function IconButton({
  label,
  children,
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-7 shrink-0 place-items-center text-mute transition-colors duration-150 hover:bg-wash hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function ArrowIcon({ direction }: { direction: "up" | "down" }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none">
      <path
        d={direction === "up" ? "M8 13V3m-4 4l4-4 4 4" : "M8 3v10m-4-4l4 4 4-4"}
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none">
      <path
        d="M3 13l1-3.5L11 2.5 13.5 5 6.5 12 3 13zM9.5 4l2.5 2.5"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  );
}

export function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none">
      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/** Accept and Reject for a part someone else proposed. */
export function ProposedControls({
  what,
  onAccept,
  onReject,
}: {
  what: string;
  onAccept: () => void;
  onReject: () => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="mr-auto text-xs font-semibold text-mute">Proposed</span>
      <SmallButton tone="primary" onClick={onAccept} aria-label={`Accept ${what}`}>
        Accept
      </SmallButton>
      <SmallButton onClick={onReject} aria-label={`Reject ${what}`}>
        Reject
      </SmallButton>
    </div>
  );
}

/** A section of a panel: a heading on the double rule, then its content. */
export function Section({
  title,
  hint,
  children,
  id,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
  id: string;
}) {
  return (
    <section aria-labelledby={id} className="px-4 pt-5 pb-1 sm:px-6">
      <h3 id={id} className="double-rule pb-1.5 text-sm font-bold">
        {title}
      </h3>
      {hint !== undefined && <p className="mt-2 text-xs text-mute">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}
