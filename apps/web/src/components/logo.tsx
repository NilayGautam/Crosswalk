/**
 * The mark: an ink tile holding two connection squares joined by a link line,
 * the canvas's own sign for "these two columns name the same thing". The
 * wordmark beside it is set in Overpass, the road-sign face, and nothing else
 * in the interface uses it except the home page's headlines.
 */
export function Mark({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className}`}
    >
      <rect width="32" height="32" className="fill-ink" />
      <path
        d="M11.5 11 C 17 11, 15 21, 20.5 21"
        className="fill-none stroke-leaf"
        strokeWidth="2.25"
        strokeLinecap="square"
      />
      <rect x="5" y="8" width="6.5" height="6.5" className="fill-leaf" />
      <rect x="20.5" y="17.5" width="6.5" height="6.5" className="fill-leaf" />
    </svg>
  );
}

/** The mark and the wordmark together, as the top bar and the sign-in form show them. */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <Mark size={size} />
      <span className="font-brand text-[1.1875rem] leading-none font-extrabold tracking-[-0.01em]">
        Crosswalk
      </span>
    </span>
  );
}
