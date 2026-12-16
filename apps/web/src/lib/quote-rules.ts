import type { Quote, QuoteStatus } from "@dispatchly/shared";

/** What staff see on a quote: a SENT quote past its date reads as expired even before the server's sweep runs. */
export type QuoteChip = "draft" | "sent" | "accepted" | "declined" | "expired";

export function quoteChip(q: Pick<Quote, "status" | "validUntil">, now = Date.now()): QuoteChip {
  if (q.status === "SENT" && q.validUntil !== null && Date.parse(q.validUntil) < now) return "expired";
  return q.status.toLowerCase() as QuoteChip;
}

export const quoteHasLink = (q: Pick<Quote, "status" | "publicToken">) => q.status !== "DRAFT" && q.publicToken !== null;

/** The page the customer opens. The token is the secret: it is never logged or shown in full anywhere but the copy action. */
export const quoteLink = (token: string, origin = window.location.origin) => `${origin}/quote/${encodeURIComponent(token)}`;

export const QUOTE_STATUSES: readonly QuoteStatus[] = ["DRAFT", "SENT", "ACCEPTED", "DECLINED", "EXPIRED"];

/** Whole pesos typed by a person ("1,500.50") to integer centavos; null when it isn't a plain amount. No floating-point drift. */
export function pesosToMinor(text: string): number | null {
  const t = text.replace(/[,\s₱]/g, "");
  if (t === "") return 0;
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** True when `start..end` sits inside one of the person's working windows. Unknown windows read as "no information" (null). */
export function insideWindows(windows: ReadonlyArray<{ startsAt: string; endsAt: string }> | undefined, start: number, end: number): boolean | null {
  if (!windows || windows.length === 0) return null;
  return windows.some((w) => Date.parse(w.startsAt) <= start && Date.parse(w.endsAt) >= end);
}
