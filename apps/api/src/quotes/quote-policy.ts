import type { QuoteLine, QuoteLineInput, QuoteStatus, Role } from "@dispatchly/shared";

const isManager = (role: Role): boolean => role === "ADMIN" || role === "CITY_MANAGER";

/** A custom (hand-priced) line has a description and a price instead of a price-list id. */
export const isCustomLine = (l: QuoteLineInput): l is Extract<QuoteLineInput, { description: string }> => "description" in l;

/**
 * Pure. Staff quote from the price list only, with no discount. A custom price or a discount is a manager's call. On an update only the
 * fields sent are judged (an absent field is not a change).
 */
export function quoteNeedsManager(role: Role, input: { lines?: readonly QuoteLineInput[]; discountMinor?: number }): boolean {
  if (isManager(role)) return false;
  return (input.discountMinor ?? 0) > 0 || (input.lines ?? []).some(isCustomLine);
}

/** Pure. Choosing a saved address is for managers: STAFF cannot list saved addresses (SEC-39), so a STAFF quote carries no address. */
export function quoteAddressNeedsManager(role: Role, addressId: string | null | undefined): boolean {
  return !isManager(role) && typeof addressId === "string";
}

/**
 * Pure. The reason a draft keeps after an update. An explicit value (or null) wins; otherwise a discount set to 0 drops the old reason, and
 * any other change keeps it. Run discountReasonProblem on the result.
 */
export function nextDiscountReason(current: string | null, sent: string | null | undefined, nextDiscountMinor: number): string | null {
  if (sent !== undefined) return sent;
  return nextDiscountMinor === 0 ? null : current;
}

export interface PriceItemRow {
  id: string;
  name: string;
  sizeLabel: string | null;
  unitPriceMinor: number;
  active: boolean;
  cityId: string | null;
}

export type ResolveResult = { ok: true; lines: QuoteLine[] } | { ok: false; reason: "unknown_price_item" | "price_item_other_city"; priceItemId: string };

/**
 * Pure. Turns the requested lines into the quote's price snapshot. A price-list line takes its price from the price list (the client's
 * number, if any, is never read); an inactive item or one for another city is refused. Totals are computed by computeQuoteMoney, not here.
 */
export function resolveQuoteLines(inputs: readonly QuoteLineInput[], priceItems: ReadonlyMap<string, PriceItemRow>, cityId: string): ResolveResult {
  const lines: QuoteLine[] = [];
  for (const l of inputs) {
    if (isCustomLine(l)) {
      lines.push({ priceItemId: null, description: l.description, qty: l.qty, unitPriceMinor: l.unitPriceMinor, totalMinor: l.qty * l.unitPriceMinor });
      continue;
    }
    const item = priceItems.get(l.priceItemId);
    if (!item || !item.active) return { ok: false, reason: "unknown_price_item", priceItemId: l.priceItemId };
    if (item.cityId !== null && item.cityId !== cityId) return { ok: false, reason: "price_item_other_city", priceItemId: l.priceItemId };
    const description = (item.sizeLabel ? `${item.name} (${item.sizeLabel})` : item.name).slice(0, 200);
    lines.push({ priceItemId: item.id, description, qty: l.qty, unitPriceMinor: item.unitPriceMinor, totalMinor: l.qty * item.unitPriceMinor });
  }
  return { ok: true, lines };
}

/** Pure. When a quote sent `now` stops being valid. */
export function validUntilFrom(now: Date, validDays: number): Date {
  return new Date(now.getTime() + validDays * 86_400_000);
}

/** Pure. A SENT quote past its date is expired even before the sweep has marked it. */
export function isPastValidity(q: { status: QuoteStatus; validUntil: Date | null }, now: Date): boolean {
  return q.status === "EXPIRED" || (q.status === "SENT" && q.validUntil !== null && q.validUntil.getTime() <= now.getTime());
}

/** Pure. Can the customer still answer? Only a SENT quote that has not run out. */
export function customerCanRespond(q: { status: QuoteStatus; validUntil: Date | null }, now: Date): boolean {
  return q.status === "SENT" && !isPastValidity(q, now);
}

/** The status the customer sees: a SENT quote past its date reads EXPIRED. */
export function visibleStatus(q: { status: QuoteStatus; validUntil: Date | null }, now: Date): QuoteStatus {
  return isPastValidity(q, now) ? "EXPIRED" : q.status;
}

/** Pure. "Teresa Villanueva" becomes "Teresa": the public page greets by first name only. */
export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

export interface PriceItemService {
  id: string;
  serviceId: string;
  kind: string;
}

/**
 * Pure. The service a quote is for: the service of its first BASE price-list line, else of its first price-list line. Null when every line is
 * custom. A service is stored through the price items on the lines (the quote has no service column).
 */
export function serviceIdOfLines(lines: ReadonlyArray<{ priceItemId: string | null }>, items: ReadonlyMap<string, PriceItemService>): string | null {
  const found = lines.flatMap((l) => (l.priceItemId && items.has(l.priceItemId) ? [items.get(l.priceItemId)!] : []));
  return (found.find((i) => i.kind === "BASE") ?? found[0])?.serviceId ?? null;
}
