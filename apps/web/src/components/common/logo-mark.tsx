/** Provisional mark: a route line between two stops. `public/favicon.svg` draws the same one. */
export function LogoMark() {
  return (
    <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="16" className="fill-ink" />
      <path d="M10 21.5c0-5.5 12-6.5 12-11" fill="none" className="stroke-ink-foreground" strokeWidth="2.25" strokeLinecap="round" />
      <circle cx="10" cy="21.5" r="2.5" className="fill-ink-foreground" />
      <circle cx="22" cy="10.5" r="2.5" className="fill-primary" />
    </svg>
  );
}
