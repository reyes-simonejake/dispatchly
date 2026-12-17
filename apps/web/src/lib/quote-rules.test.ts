import { describe, expect, it } from "vitest";
import { insideWindows, pesosToMinor, quoteChip, quoteLink } from "./quote-rules";

const NOW = Date.parse("2026-12-16T10:00:00Z");
describe("quoteChip", () => {
  it("shows a SENT quote past its date as expired", () => {
    expect(quoteChip({ status: "SENT", validUntil: "2026-12-15T10:00:00Z" }, NOW)).toBe("expired");
    expect(quoteChip({ status: "SENT", validUntil: "2026-12-30T10:00:00Z" }, NOW)).toBe("sent");
  });
  it("maps every other status as is", () => {
    expect(quoteChip({ status: "DRAFT", validUntil: null }, NOW)).toBe("draft");
    expect(quoteChip({ status: "ACCEPTED", validUntil: "2026-01-01T00:00:00Z" }, NOW)).toBe("accepted");
    expect(quoteChip({ status: "DECLINED", validUntil: null }, NOW)).toBe("declined");
    expect(quoteChip({ status: "EXPIRED", validUntil: null }, NOW)).toBe("expired");
  });
});
describe("pesosToMinor", () => {
  it("reads plain amounts without float drift", () => {
    expect(pesosToMinor("1,500.50")).toBe(150_050);
    expect(pesosToMinor("0.1")).toBe(10);
    expect(pesosToMinor("19.99")).toBe(1999);
    expect(pesosToMinor("")).toBe(0);
  });
  it("refuses anything else", () => {
    expect(pesosToMinor("-5")).toBeNull();
    expect(pesosToMinor("1.234")).toBeNull();
    expect(pesosToMinor("abc")).toBeNull();
  });
});
describe("quoteLink", () => {
  it("builds the customer page address and escapes the token", () => {
    expect(quoteLink("a b/c", "https://x.test")).toBe("https://x.test/quote/a%20b%2Fc");
  });
});
describe("insideWindows", () => {
  const w = [{ startsAt: "2026-12-17T00:00:00Z", endsAt: "2026-12-17T09:00:00Z" }];
  it("is null without information, true inside, false outside", () => {
    expect(insideWindows(undefined, 0, 1)).toBeNull();
    expect(insideWindows([], 0, 1)).toBeNull();
    expect(insideWindows(w, Date.parse("2026-12-17T01:00:00Z"), Date.parse("2026-12-17T03:00:00Z"))).toBe(true);
    expect(insideWindows(w, Date.parse("2026-12-17T08:00:00Z"), Date.parse("2026-12-17T10:00:00Z"))).toBe(false);
  });
});
