import { z } from "zod";
import { IsoDateTime, MAX_PAGE, safeText, Uuid } from "./common.js";
import { PriceItemKind, QuoteStatus } from "./enums.js";
import { bpsOfMinor, computeTotals, CurrencyCode, NonNegativeMoney, VAT_RATE_BPS } from "./money.js";
import { QuoteLine } from "./entities.js";

/** Owner: backend. A quote is valid for this many days after it is sent unless the sender says otherwise. */
export const QUOTE_DEFAULT_VALID_DAYS = 14;
export const QUOTE_MAX_VALID_DAYS = 60;
/** Owner: backend. Most lines on one quote. */
export const QUOTE_MAX_LINES = 30;
/** Owner: backend. The deposit asked when a quote is accepted: 30% of the total, in basis points. Derived, not stored (see roles/backend report). */
export const QUOTE_DEPOSIT_BPS = 3000;

const qty = z.number().int().min(1).max(999);

/**
 * Owner: backend. A line of a new quote. EITHER a price-list item (`priceItemId`: the server reads the price, a client price is
 * never trusted) OR a custom line (`description` + `unitPriceMinor`: managers only).
 */
export const QuoteLineInput = z.union([
  z.strictObject({ priceItemId: Uuid, qty }),
  z.strictObject({ description: z.string().trim().min(1, "Describe the line.").max(200), unitPriceMinor: NonNegativeMoney, qty }),
]);
export type QuoteLineInput = z.infer<typeof QuoteLineInput>;

/** Owner: backend. `POST /quotes`. `leadId` is optional; when given it must belong to the same customer and city. */
export const CreateQuoteInput = z.strictObject({
  cityId: Uuid,
  customerId: Uuid,
  leadId: Uuid.optional(),
  /**
   * Optional. The service this quote is for. Every price-list line must belong to it (422 `price_item_other_service`), and at least one
   * price-list line must exist to carry it (422 `quote_service_needs_price_item`). Without it the service is derived from the first
   * price-list line. The quote answers with `service` either way.
   */
  serviceId: Uuid.optional(),
  lines: z.array(QuoteLineInput).min(1, "Add at least one line.").max(QUOTE_MAX_LINES),
  /** Whole-quote discount in minor units (managers only). */
  discountMinor: NonNegativeMoney.default(0),
});
export type CreateQuoteInput = z.infer<typeof CreateQuoteInput>;

/** Owner: backend. `POST /quotes/:id/send`. */
export const SendQuoteInput = z.strictObject({
  validDays: z.number().int().min(1).max(QUOTE_MAX_VALID_DAYS).default(QUOTE_DEFAULT_VALID_DAYS),
});
export type SendQuoteInput = z.infer<typeof SendQuoteInput>;

/** Owner: backend. `GET /quotes`. */
export const QuoteListQuery = z.object({
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: QuoteStatus.optional(),
  cityId: Uuid.optional(),
  leadId: Uuid.optional(),
  customerId: Uuid.optional(),
});
export type QuoteListQuery = z.infer<typeof QuoteListQuery>;

/**
 * Owner: backend. A quote as staff see it (never for SUBCONTRACTOR). `publicToken` is the secret of the customer link
 * (send the customer `<web origin>/quote/<publicToken>`); null while the quote is a DRAFT. Never log it.
 * `depositMinor` and `balanceMinor` are derived from the total (30%), not stored.
 */
export const Quote = z.object({
  id: Uuid,
  status: QuoteStatus,
  cityId: Uuid,
  customerId: Uuid,
  customerName: z.string(),
  leadId: Uuid.nullable(),
  /**
   * Additive. The service of the quote, from its price-list lines; null for an all-custom quote. Use its id as the booking `serviceId`.
   * The API always sends it; it is typed optional only so older mock data keeps compiling.
   */
  service: z.object({ id: Uuid, name: z.string() }).nullable().optional(),
  currency: CurrencyCode,
  lines: z.array(QuoteLine).max(QUOTE_MAX_LINES),
  subtotalMinor: NonNegativeMoney,
  discountMinor: NonNegativeMoney,
  taxMinor: NonNegativeMoney,
  totalMinor: NonNegativeMoney,
  depositMinor: NonNegativeMoney,
  balanceMinor: NonNegativeMoney,
  publicToken: z.string().nullable(),
  validUntil: IsoDateTime.nullable(),
  sentAt: IsoDateTime.nullable(),
  acceptedAt: IsoDateTime.nullable(),
  acceptedByName: z.string().nullable(),
  declinedAt: IsoDateTime.nullable(),
  declineReason: z.string().nullable(),
  createdAt: IsoDateTime,
});
export type Quote = z.infer<typeof Quote>;

/** Owner: backend. `POST /public/quotes/:token/accept`. The typed name is the customer's acceptance (2 to 120 characters). */
export const AcceptQuoteInput = z.strictObject({
  name: safeText().pipe(z.string().trim().min(2, "Type your full name to accept.").max(120, "Keep the name under 120 characters.")),
});
export type AcceptQuoteInput = z.infer<typeof AcceptQuoteInput>;

/** Owner: backend. `POST /public/quotes/:token/decline`. */
export const DeclineQuoteInput = z.strictObject({
  reason: safeText().pipe(z.string().trim().max(500, "Keep it under 500 characters.")).optional(),
});
export type DeclineQuoteInput = z.infer<typeof DeclineQuoteInput>;

/**
 * Owner: backend. What the customer sees on the public quote page: first name, company name, the lines and totals, the dates.
 * No id of any record, no address, phone, e-mail, city, lead, price-list link or staff name. Unknown, draft and mistyped tokens are all 404.
 */
export const PublicQuote = z.object({
  status: QuoteStatus,
  companyName: z.string(),
  customerFirstName: z.string(),
  currency: CurrencyCode,
  lines: z.array(z.object({ description: z.string(), qty: z.number().int().min(1), unitPriceMinor: NonNegativeMoney, totalMinor: NonNegativeMoney })).max(QUOTE_MAX_LINES),
  subtotalMinor: NonNegativeMoney,
  discountMinor: NonNegativeMoney,
  taxMinor: NonNegativeMoney,
  totalMinor: NonNegativeMoney,
  depositMinor: NonNegativeMoney,
  balanceMinor: NonNegativeMoney,
  vatRateBps: z.number().int().min(0).max(10_000),
  validUntil: IsoDateTime.nullable(),
  sentAt: IsoDateTime.nullable(),
  acceptedAt: IsoDateTime.nullable(),
  declinedAt: IsoDateTime.nullable(),
  /** True when the quote is SENT and not past its date: Accept and Decline are on offer. */
  canRespond: z.boolean(),
});
export type PublicQuote = z.infer<typeof PublicQuote>;

export interface QuoteMoneyLine {
  qty: number;
  unitPriceMinor: number;
}

export interface QuoteMoney {
  lineTotalsMinor: number[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  depositMinor: number;
  balanceMinor: number;
}

/**
 * Owner: backend. THE quote total (pure). Prices are VAT-exclusive:
 *   subtotal = sum of qty x unit price; tax = VAT (12%) on (subtotal - discount), half away from zero; total = subtotal + tax - discount.
 * The deposit is `depositBps` of the total (default 30%), rounded half away from zero; the balance is what remains, so deposit + balance = total.
 * Integer minor units throughout; throws RangeError on a discount above the subtotal or an amount over the column maximum.
 */
export function computeQuoteMoney(input: {
  lines: readonly QuoteMoneyLine[];
  discountMinor?: number;
  vatRateBps?: number;
  depositBps?: number;
}): QuoteMoney {
  const depositBps = input.depositBps ?? QUOTE_DEPOSIT_BPS;
  const t = computeTotals({
    lines: input.lines.map((l) => ({ quantity: l.qty, unitPriceMinor: l.unitPriceMinor })),
    discountMinor: input.discountMinor ?? 0,
    vatRateBps: input.vatRateBps ?? VAT_RATE_BPS,
  });
  const depositMinor = bpsOfMinor(t.totalMinor, depositBps);
  return { ...t, depositMinor, balanceMinor: t.totalMinor - depositMinor };
}

/** Owner: backend. `GET /price-items`. Active items only; `cityId` limits to items sold in that city (items for every city always show). */
export const PriceListQuery = z.object({ cityId: Uuid.optional(), serviceId: Uuid.optional() });
export type PriceListQuery = z.infer<typeof PriceListQuery>;

/** Owner: backend. One price-list entry (VAT-exclusive price in minor units). `cityId` null = sold in every city. */
export const PriceListItem = z.object({
  id: Uuid,
  serviceId: Uuid,
  serviceName: z.string(),
  cityId: Uuid.nullable(),
  kind: PriceItemKind,
  name: z.string(),
  sizeLabel: z.string().nullable(),
  unitPriceMinor: NonNegativeMoney,
  currency: CurrencyCode,
});
export type PriceListItem = z.infer<typeof PriceListItem>;
