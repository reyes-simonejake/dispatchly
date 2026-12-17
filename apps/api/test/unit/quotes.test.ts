import { type CreateQuoteInput, PublicQuote, Quote as QuoteSchema } from "@dispatchly/shared";
import type { Quote as QuoteRow } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { toPublicQuote, toQuote } from "../../src/quotes/quote-mapper.js";
import {
  customerCanRespond,
  firstNameOf,
  isPastValidity,
  nextDiscountReason,
  type PriceItemRow,
  quoteAddressNeedsManager,
  quoteNeedsManager,
  resolveQuoteLines,
  validUntilFrom,
  visibleStatus,
} from "../../src/quotes/quote-policy.js";

const id = (n: number) => `0f000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = new Date("2026-12-14T02:00:00Z");

const item = (n: number, over: Partial<PriceItemRow> = {}): PriceItemRow => ({ id: id(n), name: "Deep clean", sizeLabel: "2 bedroom", unitPriceMinor: 350_000, active: true, cityId: null, ...over });
const items = (...rows: PriceItemRow[]) => new Map(rows.map((r) => [r.id, r]));

describe("quoteNeedsManager", () => {
  const priced = { lines: [{ priceItemId: id(1), qty: 1 }], discountMinor: 0 } as Pick<CreateQuoteInput, "lines" | "discountMinor">;
  it("STAFF: price list and no discount is fine; custom line or discount is a manager's call", () => {
    expect(quoteNeedsManager("STAFF", priced)).toBe(false);
    expect(quoteNeedsManager("STAFF", { ...priced, discountMinor: 1 })).toBe(true);
    expect(quoteNeedsManager("STAFF", { lines: [{ description: "Special", unitPriceMinor: 1, qty: 1 }], discountMinor: 0 })).toBe(true);
  });
  it("managers may do both", () => {
    expect(quoteNeedsManager("CITY_MANAGER", { lines: [{ description: "Special", unitPriceMinor: 1, qty: 1 }], discountMinor: 500 })).toBe(false);
    expect(quoteNeedsManager("ADMIN", { ...priced, discountMinor: 500 })).toBe(false);
  });
});

describe("quoteNeedsManager on an update judges only what is sent", () => {
  it("STAFF: no field is no change; a discount or a custom line is still a manager's call", () => {
    expect(quoteNeedsManager("STAFF", {})).toBe(false);
    expect(quoteNeedsManager("STAFF", { discountMinor: 0 })).toBe(false);
    expect(quoteNeedsManager("STAFF", { discountMinor: 1 })).toBe(true);
    expect(quoteNeedsManager("STAFF", { lines: [{ description: "Special", unitPriceMinor: 1, qty: 1 }] })).toBe(true);
  });
});

describe("quoteAddressNeedsManager (SEC-39: STAFF cannot list saved addresses)", () => {
  it("STAFF may not choose an address, may leave or clear it; managers may choose", () => {
    expect(quoteAddressNeedsManager("STAFF", id(1))).toBe(true);
    expect(quoteAddressNeedsManager("STAFF", undefined)).toBe(false);
    expect(quoteAddressNeedsManager("STAFF", null)).toBe(false);
    expect(quoteAddressNeedsManager("SUBCONTRACTOR", id(1))).toBe(true);
    expect(quoteAddressNeedsManager("CITY_MANAGER", id(1))).toBe(false);
    expect(quoteAddressNeedsManager("ADMIN", id(1))).toBe(false);
  });
});

describe("nextDiscountReason", () => {
  it("an explicit value or null wins; a discount set to 0 drops the old reason; anything else keeps it", () => {
    expect(nextDiscountReason("Old", "New", 100)).toBe("New");
    expect(nextDiscountReason("Old", null, 100)).toBeNull();
    expect(nextDiscountReason("Old", undefined, 0)).toBeNull();
    expect(nextDiscountReason("Old", undefined, 100)).toBe("Old");
    expect(nextDiscountReason(null, "New", 0)).toBe("New"); // then refused: discount_reason_without_discount
  });
});

describe("resolveQuoteLines: the price comes from the price list", () => {
  it("snapshots name, size and the LIST price", () => {
    const r = resolveQuoteLines([{ priceItemId: id(1), qty: 2 }], items(item(1)), id(9));
    expect(r).toEqual({ ok: true, lines: [{ priceItemId: id(1), description: "Deep clean (2 bedroom)", qty: 2, unitPriceMinor: 350_000, totalMinor: 700_000 }] });
  });
  it("keeps a custom line as typed (priceItemId null)", () => {
    const r = resolveQuoteLines([{ description: "Oven", unitPriceMinor: 80_000, qty: 3 }], items(), id(9));
    expect(r).toMatchObject({ ok: true, lines: [{ priceItemId: null, totalMinor: 240_000 }] });
  });
  it("refuses unknown, inactive and other-city items", () => {
    expect(resolveQuoteLines([{ priceItemId: id(2), qty: 1 }], items(item(1)), id(9))).toMatchObject({ ok: false, reason: "unknown_price_item" });
    expect(resolveQuoteLines([{ priceItemId: id(1), qty: 1 }], items(item(1, { active: false })), id(9))).toMatchObject({ ok: false, reason: "unknown_price_item" });
    expect(resolveQuoteLines([{ priceItemId: id(1), qty: 1 }], items(item(1, { cityId: id(7) })), id(9))).toMatchObject({ ok: false, reason: "price_item_other_city" });
    expect(resolveQuoteLines([{ priceItemId: id(1), qty: 1 }], items(item(1, { cityId: id(9) })), id(9)).ok).toBe(true);
  });
  it("caps the description at 200 characters (the database line shape)", () => {
    const r = resolveQuoteLines([{ priceItemId: id(1), qty: 1 }], items(item(1, { name: "x".repeat(300) })), id(9));
    expect(r.ok && r.lines[0]!.description.length).toBe(200);
  });
});

describe("validity and expiry", () => {
  it("valid-until is whole days after sending", () => expect(validUntilFrom(NOW, 14).toISOString()).toBe("2026-12-28T02:00:00.000Z"));
  it("a SENT quote past its date reads EXPIRED before the sweep runs", () => {
    const past = { status: "SENT" as const, validUntil: new Date(NOW.getTime() - 1) };
    expect(isPastValidity(past, NOW)).toBe(true);
    expect(visibleStatus(past, NOW)).toBe("EXPIRED");
    expect(customerCanRespond(past, NOW)).toBe(false);
  });
  it("on the exact instant it is expired; one second earlier it is open", () => {
    expect(customerCanRespond({ status: "SENT", validUntil: new Date(NOW.getTime() + 1000) }, NOW)).toBe(true);
    expect(customerCanRespond({ status: "SENT", validUntil: NOW }, NOW)).toBe(false);
  });
  it("only SENT can be answered; accepted and declined stay as they are", () => {
    for (const status of ["DRAFT", "ACCEPTED", "DECLINED", "EXPIRED"] as const) expect(customerCanRespond({ status, validUntil: null }, NOW)).toBe(false);
    expect(visibleStatus({ status: "ACCEPTED", validUntil: new Date(0) }, NOW)).toBe("ACCEPTED");
  });
  it("first name only", () => {
    expect(firstNameOf("  Teresa  Villanueva ")).toBe("Teresa");
    expect(firstNameOf("")).toBe("");
  });
});

const row = (over: Partial<QuoteRow> = {}): QuoteRow =>
  ({
    id: id(1), companyId: id(2), cityId: id(3), leadId: id(4), customerId: id(5), status: "SENT", currency: "PHP",
    lines: [{ priceItemId: id(6), description: "Deep clean", qty: 1, unitPriceMinor: 100_000, totalMinor: 100_000 }, { junk: true }],
    subtotalMinor: 100_000, discountMinor: 0, discountReason: null, addressId: null, taxMinor: 12_000, totalMinor: 112_000, publicToken: "secret-token-value", validUntil: new Date("2026-12-28T02:00:00Z"),
    sentAt: NOW, acceptedAt: null, acceptedByName: null, declinedAt: null, declineReason: null, createdAt: NOW, updatedAt: NOW, deletedAt: null, ...over,
  }) as QuoteRow;

describe("quote mappers", () => {
  it("staff quote: token only after DRAFT; deposit is 30% and balance the rest; junk lines are dropped", () => {
    const sent = toQuote(row(), "Teresa Villanueva");
    expect(QuoteSchema.safeParse(sent).success).toBe(true);
    expect(sent.publicToken).toBe("secret-token-value");
    expect(sent.depositMinor).toBe(33_600);
    expect(sent.depositMinor + sent.balanceMinor).toBe(sent.totalMinor);
    expect(sent.lines).toHaveLength(1);
    expect(toQuote(row({ status: "DRAFT" }), "T").publicToken).toBeNull();
  });
  it("public quote carries nothing that identifies a record or a contact", () => {
    const pub = toPublicQuote(row({ acceptedByName: "Teresa V." }), "Fixture Co", "Teresa Villanueva", NOW);
    expect(PublicQuote.safeParse(pub).success).toBe(true);
    const text = JSON.stringify(pub);
    for (const secret of [id(1), id(2), id(3), id(4), id(5), id(6), "secret-token-value", "Villanueva", "Teresa V."]) expect(text, secret).not.toContain(secret);
    expect(pub.customerFirstName).toBe("Teresa");
    expect(pub.canRespond).toBe(true);
    expect(pub.vatRateBps).toBe(1200);
  });
  it("staff quote carries the discount reason and the address id; the public quote carries neither", () => {
    const r = row({ discountMinor: 10_000, discountReason: "Loyal customer since 2024", addressId: id(7), subtotalMinor: 110_000, taxMinor: 12_000, totalMinor: 112_000 });
    const staff = toQuote(r, "Teresa Villanueva");
    expect(QuoteSchema.safeParse(staff).success).toBe(true);
    expect(staff).toMatchObject({ discountReason: "Loyal customer since 2024", addressId: id(7) });
    const text = JSON.stringify(toPublicQuote(r, "Co", "Teresa Villanueva", NOW));
    expect(text).not.toContain("Loyal customer");
    expect(text).not.toContain(id(7));
  });
  it("public status reads EXPIRED once the date passed", () => {
    const pub = toPublicQuote(row({ validUntil: new Date(NOW.getTime() - 1) }), "Co", "T", NOW);
    expect(pub).toMatchObject({ status: "EXPIRED", canRespond: false });
  });
});
