import { z } from "zod";

/**
 * Money. Owner: backend.
 *
 * - Every amount is an integer number of MINOR units (centavos for PHP). Never a float.
 * - The demo runs in one currency, the Philippine peso. Import these constants instead of writing "PHP" or 12% anywhere else.
 * - Totals are computed ONLY by `computeTotals` so API, UI and the DB CHECK constraints
 *   (invoices_total_matches, quotes_total_matches, invoice_lines_total_matches) always agree.
 */

/** ISO 4217 code of the only currency the demo uses. */
export const CURRENCY = "PHP" as const;
export type Currency = typeof CURRENCY;
/** Minor units per major unit (100 centavos = 1 peso). */
export const MINOR_UNITS_PER_MAJOR = 100;
/** Locale used for display formatting. */
export const MONEY_LOCALE = "en-PH";
/** Philippine VAT, 12%, in basis points (1 bp = 0.01%). */
export const VAT_RATE_BPS = 1200;
/** Postgres `integer` upper bound: money columns are Int (32-bit). */
export const MAX_MONEY_MINOR = 2_147_483_647;

/** Owner: backend. An amount in minor units. May be negative (adjustments, refunds); use NonNegativeMoney for prices. */
export const Money = z.number().int().min(-MAX_MONEY_MINOR).max(MAX_MONEY_MINOR);
export type Money = z.infer<typeof Money>;

/** Owner: backend. A non-negative amount in minor units (prices, totals). */
export const NonNegativeMoney = z.number().int().min(0).max(MAX_MONEY_MINOR);
export type NonNegativeMoney = z.infer<typeof NonNegativeMoney>;

/** Owner: backend. The currency field on money-bearing records. Only PHP is accepted. */
export const CurrencyCode = z.literal(CURRENCY);

function assertInt(name: string, value: number): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${name} must be a whole number of minor units, got ${value}`);
}

/**
 * Converts a major-unit amount typed by a person (e.g. 2450.5 pesos) to minor units (245050).
 * Rounds to the nearest centavo so binary float noise (19.99 * 100 = 1998.999...) cannot leak in.
 */
export function toMinor(major: number): number {
  if (!Number.isFinite(major)) throw new RangeError(`amount must be a finite number, got ${major}`);
  const minor = Math.round(major * MINOR_UNITS_PER_MAJOR);
  return minor === 0 ? 0 : minor; // normalise -0
}

/** Formats minor units for display, e.g. 245050 -> "₱2,450.50". Display only: never parse the result back. */
export function formatMoney(minor: number): string {
  assertInt("minor", minor);
  return new Intl.NumberFormat(MONEY_LOCALE, { style: "currency", currency: CURRENCY }).format(
    minor / MINOR_UNITS_PER_MAJOR,
  );
}

/** Rounds `numerator / denominator` half away from zero, in integers only. */
function divRoundHalfAwayFromZero(numerator: number, denominator: number): number {
  const sign = numerator < 0 ? -1 : 1;
  const abs = Math.abs(numerator);
  const q = Math.floor(abs / denominator);
  const r = abs - q * denominator;
  const rounded = r * 2 >= denominator ? q + 1 : q;
  return rounded === 0 ? 0 : sign * rounded;
}

/** quantity × unit price, in minor units (matches the invoice_lines CHECK). */
export function lineTotalMinor(quantity: number, unitPriceMinor: number): number {
  assertInt("quantity", quantity);
  assertInt("unitPriceMinor", unitPriceMinor);
  if (quantity < 1) throw new RangeError("quantity must be at least 1");
  if (unitPriceMinor < 0) throw new RangeError("unitPriceMinor must not be negative");
  const total = quantity * unitPriceMinor;
  if (total > MAX_MONEY_MINOR) throw new RangeError("line total exceeds the maximum amount");
  return total;
}

/** Tax on a net amount at `rateBps`, rounded half away from zero to the nearest minor unit. */
export function taxMinor(netMinor: number, rateBps: number = VAT_RATE_BPS): number {
  assertInt("netMinor", netMinor);
  assertInt("rateBps", rateBps);
  if (rateBps < 0 || rateBps > 10_000) throw new RangeError("rateBps must be between 0 and 10000");
  return divRoundHalfAwayFromZero(netMinor * rateBps, 10_000);
}

/** A share of an amount in basis points (e.g. a 30% deposit = 3000 bps), rounded half away from zero. Same rounding as VAT. */
export function bpsOfMinor(amountMinor: number, rateBps: number): number {
  return taxMinor(amountMinor, rateBps);
}

export interface TotalsLineInput {
  quantity: number;
  unitPriceMinor: number;
}

export interface Totals {
  lineTotalsMinor: number[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/**
 * THE totals function (SPEC §6 rule 4) for quotes and invoices. Prices are VAT-exclusive.
 *   subtotal = Σ (quantity × unit price)
 *   tax      = VAT on (subtotal − discount), rounded half away from zero
 *   total    = subtotal + tax − discount      ← exactly the DB CHECK
 */
export function computeTotals(input: {
  lines: readonly TotalsLineInput[];
  discountMinor?: number;
  vatRateBps?: number;
}): Totals {
  const discount = input.discountMinor ?? 0;
  const rate = input.vatRateBps ?? VAT_RATE_BPS;
  assertInt("discountMinor", discount);
  if (discount < 0) throw new RangeError("discountMinor must not be negative");

  const lineTotalsMinor = input.lines.map((l) => lineTotalMinor(l.quantity, l.unitPriceMinor));
  const subtotal = lineTotalsMinor.reduce((sum, t) => sum + t, 0);
  if (discount > subtotal) throw new RangeError("discount cannot exceed the subtotal");

  const tax = taxMinor(subtotal - discount, rate);
  const total = subtotal + tax - discount;
  if (subtotal > MAX_MONEY_MINOR || total > MAX_MONEY_MINOR) throw new RangeError("total exceeds the maximum amount");

  return { lineTotalsMinor, subtotalMinor: subtotal, discountMinor: discount, taxMinor: tax, totalMinor: total };
}
