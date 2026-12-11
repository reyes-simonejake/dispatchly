import { describe, expect, it } from "vitest";
import { formatMoney, formatMoneyFit, formatWait } from "./format";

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

describe("formatWait", () => {
  it("speaks in the unit a person thinks in, rounding up", () => {
    expect(formatWait(45)).toBe("45 seconds");
    expect(formatWait(60)).toBe("1 minute");
    expect(formatWait(61)).toBe("2 minutes");
    expect(formatWait(3600)).toBe("1 hour");
    expect(formatWait(3601)).toBe("2 hours");
    expect(formatWait(90_000)).toBe("2 days");
  });
});
