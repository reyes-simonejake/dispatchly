import { describe, expect, it } from "vitest";
import {
  CURRENCY,
  MAX_MONEY_MINOR,
  Money,
  VAT_RATE_BPS,
  computeTotals,
  formatMoney,
  lineTotalMinor,
  taxMinor,
  toMinor,
} from "./money.js";

describe("currency constants", () => {
  it("is the Philippine peso with 12% VAT", () => {
    expect(CURRENCY).toBe("PHP");
    expect(VAT_RATE_BPS).toBe(1200);
  });
});

describe("Money schema", () => {
  it("accepts integers, including negative adjustments", () => {
    expect(Money.parse(245050)).toBe(245050);
    expect(Money.parse(-100)).toBe(-100);
  });
  it.each([12.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_MONEY_MINOR + 1])("rejects %s", (v) => {
    expect(Money.safeParse(v).success).toBe(false);
  });
});

describe("toMinor", () => {
  it("converts pesos to centavos without float noise", () => {
    expect(toMinor(19.99)).toBe(1999);
    expect(toMinor(2450)).toBe(245000);
    expect(toMinor(0.1 + 0.2)).toBe(30);
  });
  it("never returns -0", () => {
    expect(Object.is(toMinor(-0.001), 0)).toBe(true);
  });
  it("rejects non-finite input", () => {
    expect(() => toMinor(Number.NaN)).toThrow(RangeError);
  });
});

describe("formatMoney", () => {
  it("formats centavos as pesos", () => {
    expect(formatMoney(245050)).toMatch(/2,450\.50/);
    expect(formatMoney(245050)).toMatch(/₱|PHP/);
  });
  it("refuses fractional minor units", () => {
    expect(() => formatMoney(1.5)).toThrow(RangeError);
  });
});

describe("lineTotalMinor", () => {
  it("multiplies quantity by unit price", () => {
    expect(lineTotalMinor(3, 150000)).toBe(450000);
  });
  it.each([
    [0, 100],
    [1.5, 100],
    [1, -1],
    [1, 0.5],
  ])("rejects qty=%s unit=%s", (q, u) => {
    expect(() => lineTotalMinor(q, u)).toThrow(RangeError);
  });
  it("rejects totals beyond the Int column", () => {
    expect(() => lineTotalMinor(2, MAX_MONEY_MINOR)).toThrow(RangeError);
  });
});

describe("taxMinor", () => {
  it("is 12% by default", () => {
    expect(taxMinor(100000)).toBe(12000);
  });
  it("rounds half away from zero", () => {
    // 12% of 1 = 0.12 -> 0; 12% of 4 = 0.48 -> 0; 12% of 5 = 0.6 -> 1; 12% of 125 = 15.0
    expect(taxMinor(1)).toBe(0);
    expect(taxMinor(4)).toBe(0);
    expect(taxMinor(5)).toBe(1);
    // exact half: 50% of 1 = 0.5 -> 1, and -0.5 -> -1
    expect(taxMinor(1, 5000)).toBe(1);
    expect(taxMinor(-1, 5000)).toBe(-1);
  });
  it("rejects a rate outside 0..10000 bps", () => {
    expect(() => taxMinor(100, 10001)).toThrow(RangeError);
  });
});

describe("computeTotals", () => {
  it("satisfies total = subtotal + tax - discount (the DB CHECK)", () => {
    const t = computeTotals({
      lines: [
        { quantity: 1, unitPriceMinor: 245000 },
        { quantity: 2, unitPriceMinor: 35050 },
      ],
      discountMinor: 15000,
    });
    expect(t.lineTotalsMinor).toEqual([245000, 70100]);
    expect(t.subtotalMinor).toBe(315100);
    // VAT on (315100 - 15000) = 300100 * 0.12 = 36012
    expect(t.taxMinor).toBe(36012);
    expect(t.totalMinor).toBe(t.subtotalMinor + t.taxMinor - t.discountMinor);
    expect(t.totalMinor).toBe(336112);
  });
  it("handles no lines", () => {
    expect(computeTotals({ lines: [] })).toEqual({
      lineTotalsMinor: [],
      subtotalMinor: 0,
      discountMinor: 0,
      taxMinor: 0,
      totalMinor: 0,
    });
  });
  it("supports a zero VAT rate", () => {
    expect(computeTotals({ lines: [{ quantity: 1, unitPriceMinor: 999 }], vatRateBps: 0 }).totalMinor).toBe(999);
  });
  it("rejects a discount larger than the subtotal or negative", () => {
    expect(() => computeTotals({ lines: [{ quantity: 1, unitPriceMinor: 100 }], discountMinor: 101 })).toThrow(RangeError);
    expect(() => computeTotals({ lines: [{ quantity: 1, unitPriceMinor: 100 }], discountMinor: -1 })).toThrow(RangeError);
  });
  it("only ever returns integers", () => {
    for (let unit = 1; unit < 500; unit += 7) {
      const t = computeTotals({ lines: [{ quantity: 3, unitPriceMinor: unit }], discountMinor: unit % 5 });
      for (const v of [t.subtotalMinor, t.taxMinor, t.totalMinor]) expect(Number.isInteger(v)).toBe(true);
    }
  });
});
