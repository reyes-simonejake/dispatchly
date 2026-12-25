import { describe, expect, it } from "vitest";
import { parsePesos } from "./money-input";

describe("parsePesos, what a person types in a money box", () => {
  it("reads grouped amounts and the peso sign", () => {
    expect(parsePesos("₱ 1,234.5")).toBe(123_450);
    expect(parsePesos("1,000,000.01")).toBe(100_000_001);
    expect(parsePesos("0.01")).toBe(1);
  });

  // P4B-S7 (handoffs/2026-12-25-qa-to-frontend-phase4b-screens.md): commas are removed wherever they are, so "1,5" (or a
  // slipped "12,50") records ₱15 (or ₱1,250) without a word. Remove `.fails` when a misplaced comma is refused.
  it.fails("refuses a comma that is not grouping thousands", () => {
    expect(parsePesos("1,5")).toBeNull();
    expect(parsePesos("12,50")).toBeNull();
  });
});
