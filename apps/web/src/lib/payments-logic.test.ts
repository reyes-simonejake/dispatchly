import type { PaymentListItem } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/client";
import { createAttemptLedger, isUnknownOutcome } from "./money-attempts";
import { lastDays } from "./date-range";
import { earliestReceived, hasMisplacedComma, isReceivedTooOld, isTooLargePesos, localDateTime, parsePesos, pesosForInput } from "./money-input";
import { paymentProblem, paymentState, refundLeft } from "./payment-words";

describe("peso box", () => {
  it.each([
    ["1500", 150_000],
    ["1,234.5", 123_450],
    ["₱ 0.05", 5],
    ["1,000,000.01", 100_000_001],
    [" 12,500 ", 1_250_000],
    ["1500.", 150_000],
    ["19.99", 1999],
  ])("reads %s as centavos without floating point", (text, minor) => expect(parsePesos(text)).toBe(minor));

  it.each(["", "abc", "-5", "1.234", "1e3", "999999999999", "1,5", "12,50", "1,5000", "0,500", ",500", "1,500,", "1,,500", "1500,000", "1 5", "1.500,50"])("refuses %j", (text) => expect(parsePesos(text)).toBeNull());

  it("tells a huge number apart from nonsense", () => {
    expect(isTooLargePesos("99,999,999")).toBe(true);
    expect(isTooLargePesos("abc")).toBe(false);
    expect(isTooLargePesos("10")).toBe(false);
  });
  it("starts a box with the exact figure", () => expect(pesosForInput(100_005)).toBe("1000.05"));
  it("writes a datetime-local value", () => expect(localDateTime(new Date(2026, 0, 5, 9, 7))).toBe("2026-01-05T09:07"));
  it("counts today in a range", () => expect(lastDays(30, Date.parse("2026-12-25T12:00:00Z"))).toEqual({ from: "2026-11-26", to: "2026-12-25" }));
});

describe("idempotency keys", () => {
  const ledger = () => {
    let n = 0;
    return createAttemptLedger(() => `key-${++n}`);
  };

  it("keeps the key for the same request on the same record, however often the dialog is reopened", () => {
    const l = ledger();
    expect(l.keyFor("refund:p1", "a", null)).toBe("key-1");
    l.failed("refund:p1", "key-1", true);
    expect(l.keyFor("refund:p1", "a", null)).toBe("key-1");
    expect(l.keyFor("refund:p2", "a", null)).toBe("key-2");
  });
  it("gives a changed request its own key, and the old one still has its own", () => {
    const l = ledger();
    l.keyFor("s", "a", null);
    expect(l.keyFor("s", "b", null)).toBe("key-2");
    expect(l.keyFor("s", "a", null)).toBe("key-1");
  });
  it("starts again after a success", () => {
    const l = ledger();
    l.keyFor("s", "a", null);
    l.done("s");
    expect(l.keyFor("s", "a", null)).toBe("key-2");
  });
  it("asks to warn before a different request, once per request, and never for the unsure one", () => {
    const l = ledger();
    l.failed("s", l.keyFor("s", "a", "typed a"), true);
    expect(l.unsure("s")?.draft).toBe("typed a");
    expect(l.mustWarn("s", "a")).toBeUndefined();
    expect(l.mustWarn("s", "b")?.draft).toBe("typed a");
    l.told("s", "b");
    expect(l.mustWarn("s", "b")).toBeUndefined();
    expect(l.mustWarn("s", "c")).toBeDefined();
  });
  it("does not let a later refusal clear an earlier unsure", () => {
    const l = ledger();
    const key = l.keyFor("s", "a", null);
    l.failed("s", key, true);
    l.failed("s", key, false);
    expect(l.unsure("s")?.key).toBe(key);
  });
  it("says nothing after a plain refusal", () => {
    const l = ledger();
    l.failed("s", l.keyFor("s", "a", null), false);
    expect(l.unsure("s")).toBeUndefined();
    expect(l.mustWarn("s", "b")).toBeUndefined();
  });
  it("uses a UUID by default", () => expect(createAttemptLedger().keyFor("s", "a", null)).toMatch(/^[0-9a-f-]{36}$/));
  it.each([
    [new ApiError(0, "x"), true],
    [new ApiError(408, "x"), true],
    [new ApiError(500, "x"), true],
    [new ApiError(502, "x"), true],
    [new SyntaxError("bad body"), true],
    [new ApiError(503, "x", "payments_unavailable"), false],
    [new ApiError(422, "x", "payment_exceeds_balance"), false],
    [new ApiError(409, "x", "invoice_not_payable"), false],
    [new ApiError(429, "x"), false],
  ])("knows whether %s leaves the outcome unknown", (error, unknown) => expect(isUnknownOutcome(error)).toBe(unknown));
});

const payment = (over: Partial<PaymentListItem> = {}) => ({ status: "SUCCEEDED", method: "CARD", linkOpen: false, failureCode: null, amountMinor: 10_000, refundedMinor: 0, pendingRefundMinor: 0, pendingDisputeMinor: 0, ...over }) as PaymentListItem;

describe("payment words", () => {
  it("never calls a pending payment done", () => {
    expect(paymentState(payment({ status: "PENDING", linkOpen: true }))).toEqual({ label: "Waiting for the customer", tone: "waiting" });
    expect(paymentState(payment({ status: "PENDING" })).tone).toBe("waiting");
  });
  it("makes a wrong amount stand out and keeps an expired link quiet", () => {
    expect(paymentState(payment({ status: "FAILED", failureCode: "amount_mismatch" })).tone).toBe("attention");
    expect(paymentState(payment({ status: "FAILED", failureCode: "expired" })).tone).toBe("failed");
  });
  it("counts waiting refunds against what is left, as the server does", () => {
    expect(refundLeft(payment({ refundedMinor: 2000, pendingRefundMinor: 3000 }))).toBe(5000);
    expect(refundLeft(payment({ pendingRefundMinor: 10_000 }))).toBe(0);
    expect(refundLeft(payment({ status: "PENDING" }))).toBe(0);
  });
  it("holds disputed money back too, apart from refunds", () => {
    expect(refundLeft(payment({ pendingDisputeMinor: 10_000 }))).toBe(0);
    expect(refundLeft(payment({ pendingDisputeMinor: 4000 }))).toBe(6000);
    expect(refundLeft(payment({ pendingDisputeMinor: 4000, pendingRefundMinor: 1000, refundedMinor: 2000 }))).toBe(3000);
  });
  it("words the same code differently for a link and for cash", () => {
    const e = new ApiError(409, "raw", "invoice_has_pending_payment");
    expect(paymentProblem(e, "link")).toMatch(/try again in a few minutes/i);
    expect(paymentProblem(e, "record")).toMatch(/cancel the link first/i);
  });
  it("keeps a link open in the words when cancelling it fails", () => {
    expect(paymentProblem(new ApiError(503, "x", "payments_unavailable"), "cancel")).toMatch(/still open/i);
    expect(paymentProblem(new ApiError(503, "x", "payments_unavailable"), "refund")).toMatch(/nothing was refunded/i);
  });
  it("says card payments are off, and that a lost connection will not charge twice", () => {
    expect(paymentProblem(new ApiError(503, "x", "payments_unavailable"), "link")).toMatch(/card payments are off/i);
    expect(paymentProblem(new ApiError(0, "x"), "refund")).toMatch(/not be taken twice/i);
  });
});

describe("money words and dates", () => {
  it("says misplaced commas are the problem only when they are", () => {
    expect(hasMisplacedComma("1,5")).toBe(true);
    expect(hasMisplacedComma("1,500")).toBe(false);
    expect(hasMisplacedComma("a,b")).toBe(false);
  });
  it("has plain words for a date more than a year ago", () => expect(paymentProblem(new ApiError(422, "x", "received_at_too_old"), "record")).toMatch(/more than a year ago/));
  it("offers no date over 366 days ago", () => {
    const now = new Date(2026, 11, 25, 10, 30, 45).getTime();
    expect(isReceivedTooOld(earliestReceived(now), now)).toBe(false);
    expect(isReceivedTooOld(localDateTime(new Date(now - 367 * 86_400_000)), now)).toBe(true);
    expect(isReceivedTooOld(localDateTime(new Date(now - 365 * 86_400_000)), now)).toBe(false);
  });
});
