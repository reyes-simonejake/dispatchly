import type { PaymentListItem } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/client";
import { createActionKeys } from "./action-keys";
import { lastDays } from "./date-range";
import { isTooLargePesos, localDateTime, parsePesos, pesosForInput } from "./money-input";
import { paymentProblem, paymentState, refundLeft } from "./payment-words";

describe("peso box", () => {
  it.each([
    ["1500", 150_000],
    ["1,234.5", 123_450],
    ["₱ 0.05", 5],
    ["19.99", 1999],
  ])("reads %s as centavos without floating point", (text, minor) => expect(parsePesos(text)).toBe(minor));

  it.each(["", "abc", "-5", "1.234", "1e3", "999999999999"])("refuses %j", (text) => expect(parsePesos(text)).toBeNull());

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
  it("keeps the key for a retry of the same action and makes a new one for anything else", () => {
    let n = 0;
    const keys = createActionKeys(() => `key-${++n}`);
    expect(keys.keyFor("a")).toBe("key-1");
    expect(keys.keyFor("a")).toBe("key-1");
    expect(keys.keyFor("b")).toBe("key-2");
    keys.finish();
    expect(keys.keyFor("b")).toBe("key-3");
  });
  it("uses a UUID by default", () => expect(createActionKeys().keyFor("x")).toMatch(/^[0-9a-f-]{36}$/));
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
