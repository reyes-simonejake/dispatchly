import type { ReactNode } from "react";

/**
 * The name on a phone list card, as the card's one button: its hit area and focus ring
 * stretch over the whole card (the card needs `relative`). Other controls on the card
 * sit above it with `relative z-10`, so no button is nested inside another.
 */
export function CardButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-w-0 truncate text-left font-medium outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
    >
      {children}
    </button>
  );
}
