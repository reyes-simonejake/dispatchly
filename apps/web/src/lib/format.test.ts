import { describe, expect, it } from "vitest";
import { formatMoney, formatMoneyFit } from "./format";

describe("formatMoneyFit", () => {
  it("keeps exact pesos and centavos for everyday amounts", () => {
    expect(formatMoneyFit(128_450)).toBe(formatMoney(128_450));
    expect(formatMoneyFit(999_999_999)).toBe(formatMoney(999_999_999));
  });

  it("goes compact from ₱10 million so it fits a table cell", () => {
    const text = formatMoneyFit(987_654_321_000);
    expect(text.length).toBeLessThan(formatMoney(987_654_321_000).length);
    expect(text).toMatch(/B$/);
  });
});
