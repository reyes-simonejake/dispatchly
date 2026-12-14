import type { PublicQuote } from "@dispatchly/shared";

export type QuoteView = "open" | "accepted" | "declined" | "expired" | "withdrawn";

/** What the customer should see. EXPIRED can appear the moment the date passes, before any sweep runs. */
export function quoteView(q: Pick<PublicQuote, "status" | "canRespond" | "validUntil">, now = Date.now()): QuoteView {
  if (q.status === "ACCEPTED") return "accepted";
  if (q.status === "DECLINED") return "declined";
  if (q.status === "EXPIRED") return "expired";
  if (q.status === "SENT") {
    if (q.validUntil && Date.parse(q.validUntil) < now) return "expired";
    return q.canRespond ? "open" : "expired";
  }
  return "withdrawn";
}
