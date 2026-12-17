import { bpsOfMinor, type PublicQuote, type Quote, QUOTE_DEPOSIT_BPS, QuoteLine, VAT_RATE_BPS } from "@dispatchly/shared";
import type { Quote as QuoteRow } from "@prisma/client";
import { customerCanRespond, firstNameOf, visibleStatus } from "./quote-policy.js";

/** Pure. The stored JSON lines, read leniently: an unusable entry is dropped rather than failing the whole page. */
export function readLines(json: unknown): QuoteLine[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((l) => {
    const r = QuoteLine.safeParse(l);
    return r.success ? [r.data] : [];
  });
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Pure. A quote for staff. The customer link token is only included once the quote has left DRAFT. */
export function toQuote(row: QuoteRow, customerName: string, service: { id: string; name: string } | null = null): Quote {
  const deposit = bpsOfMinor(row.totalMinor, QUOTE_DEPOSIT_BPS);
  return {
    id: row.id,
    status: row.status,
    cityId: row.cityId,
    customerId: row.customerId,
    customerName,
    leadId: row.leadId,
    service,
    currency: "PHP",
    lines: readLines(row.lines),
    subtotalMinor: row.subtotalMinor,
    discountMinor: row.discountMinor,
    discountReason: row.discountReason,
    addressId: row.addressId,
    taxMinor: row.taxMinor,
    totalMinor: row.totalMinor,
    depositMinor: deposit,
    balanceMinor: row.totalMinor - deposit,
    publicToken: row.status === "DRAFT" ? null : row.publicToken,
    validUntil: iso(row.validUntil),
    sentAt: iso(row.sentAt),
    acceptedAt: iso(row.acceptedAt),
    acceptedByName: row.acceptedByName,
    declinedAt: iso(row.declinedAt),
    declineReason: row.declineReason,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Pure. What the customer sees. Nothing here identifies a record or reveals contact data. */
export function toPublicQuote(row: QuoteRow, companyName: string, customerName: string, now: Date): PublicQuote {
  const deposit = bpsOfMinor(row.totalMinor, QUOTE_DEPOSIT_BPS);
  return {
    status: visibleStatus(row, now),
    companyName,
    customerFirstName: firstNameOf(customerName),
    currency: "PHP",
    lines: readLines(row.lines).map((l) => ({ description: l.description, qty: l.qty, unitPriceMinor: l.unitPriceMinor, totalMinor: l.totalMinor })),
    subtotalMinor: row.subtotalMinor,
    discountMinor: row.discountMinor,
    taxMinor: row.taxMinor,
    totalMinor: row.totalMinor,
    depositMinor: deposit,
    balanceMinor: row.totalMinor - deposit,
    vatRateBps: VAT_RATE_BPS,
    validUntil: iso(row.validUntil),
    sentAt: iso(row.sentAt),
    acceptedAt: iso(row.acceptedAt),
    declinedAt: iso(row.declinedAt),
    canRespond: customerCanRespond(row, now),
  };
}
