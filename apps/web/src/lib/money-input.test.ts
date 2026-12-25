import { describe, expect, it } from "vitest";
import { parsePesos } from "./money-input";

describe("parsePesos, what a person types in a money box", () => {
  it("reads grouped amounts and the peso sign", () => {
    expect(parsePesos("₱ 1,234.5")).toBe(123_450);
    expect(parsePesos("1,000,000.01")).toBe(100_000_001);
    expect(parsePesos("0.01")).toBe(1);
  });

  // P4B-S7: removing every comma would record "1,5" as ₱15 (or a slipped "12,50" as ₱1,250) without a word.
  it("refuses a comma that is not grouping thousands", () => {
    expect(parsePesos("1,5")).toBeNull();
    expect(parsePesos("12,50")).toBeNull();
  });
});
