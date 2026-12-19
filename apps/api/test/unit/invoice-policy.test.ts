import { computeInvoiceTotals, computeQuoteMoney, InvoiceDetail as InvoiceDetailSchema, Invoice as InvoiceSchema, type QuoteLine } from "@dispatchly/shared";
import type { Invoice as InvoiceRow, InvoiceLine as InvoiceLineRow, Payment as PaymentRow } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { toInvoice, toInvoiceDetail, toPayment } from "../../src/invoices/invoice-mapper.js";
import {
  canInvoiceJob,
  depositsToCarry,
  draftLinesFromResolved,
  dropMissingPriceItems,
  dueAtFrom,
  linesSourceProblem,
  QuoteSnapshotError,
  sendProblem,
  snapshotFromQuote,
  statusOnSend,
  voidProblem,
} from "../../src/invoices/invoice-policy.js";

const PI = "0f000000-0000-4000-8000-0000000000a1";
const quoteLines: QuoteLine[] = [
  { priceItemId: PI, description: "Regular clean (2 bedroom)", qty: 2, unitPriceMinor: 250_000, totalMinor: 500_000 },
  { priceItemId: null, description: "Balcony", qty: 1, unitPriceMinor: 33_333, totalMinor: 33_333 },
];
function storedQuote(discountMinor = 0, discountReason: string | null = null) {
  const m = computeQuoteMoney({ lines: quoteLines.map((l) => ({ qty: l.qty, unitPriceMinor: l.unitPriceMinor })), discountMinor });
  return { lines: quoteLines, subtotalMinor: m.subtotalMinor, discountMinor, discountReason, taxMinor: m.taxMinor, totalMinor: m.totalMinor };
}

describe("which jobs and inputs", () => {
  it.each([["DONE", true], ["PAID", true], ["SCHEDULED", false], ["IN_PROGRESS", false], ["CANCELLED", false]] as const)("job %s invoiceable: %s", (s, ok) => {
    expect(canInvoiceJob(s)).toBe(ok);
  });
  it("a quoted job copies: lines, a discount or a reason are refused", () => {
    expect(linesSourceProblem(true, {})).toBeNull();
    expect(linesSourceProblem(true, { lines: [] })).toBe("invoice_lines_from_quote");
    expect(linesSourceProblem(true, { discountMinor: 0 })).toBe("invoice_lines_from_quote");
    expect(linesSourceProblem(true, { discountReason: "x" })).toBe("invoice_lines_from_quote");
  });
  it("a job without a quote needs lines", () => {
    expect(linesSourceProblem(false, {})).toBe("job_has_no_quote");
    expect(linesSourceProblem(false, { lines: [{}] })).toBeNull();
  });
});

describe("send and void", () => {
  it("only a DRAFT is sent", () => {
    expect(sendProblem("DRAFT")).toBeNull();
    for (const s of ["SENT", "PART_PAID", "PAID", "VOID"] as const) expect(sendProblem(s)).toBe("invoice_invalid_transition");
  });
  it("sending moves to SENT, or straight to PART_PAID / PAID when a deposit covers it; a zero total is PAID", () => {
    expect(statusOnSend(100, 0)).toBe("SENT");
    expect(statusOnSend(100, 30)).toBe("PART_PAID");
    expect(statusOnSend(100, 100)).toBe("PAID");
    expect(statusOnSend(100, 130)).toBe("PAID");
    expect(statusOnSend(0, 0)).toBe("PAID");
  });
  it("void needs nothing paid and is final", () => {
    expect(voidProblem("DRAFT", 0)).toBeNull();
    expect(voidProblem("SENT", 0)).toBeNull();
    expect(voidProblem("DRAFT", 1)).toBe("invoice_has_payments"); // a carried deposit
    expect(voidProblem("PART_PAID", 10)).toBe("invoice_has_payments");
    expect(voidProblem("PAID", 100)).toBe("invoice_has_payments");
    expect(voidProblem("VOID", 0)).toBe("invoice_invalid_transition");
  });
  it("void: any PENDING payment blocks it; money received and an already-VOID invoice keep their own codes first", () => {
    expect(voidProblem("DRAFT", 0, 1)).toBe("invoice_has_pending_payment");
    expect(voidProblem("SENT", 0, 3)).toBe("invoice_has_pending_payment");
    expect(voidProblem("DRAFT", 0, 0)).toBeNull();
    expect(voidProblem("PART_PAID", 10, 1)).toBe("invoice_has_payments");
    expect(voidProblem("VOID", 0, 1)).toBe("invoice_invalid_transition");
  });
  it("due date: whole days after the issue time; 0 = the same instant", () => {
    const t = new Date("2026-12-18T23:59:59.999Z");
    expect(dueAtFrom(t, 0).toISOString()).toBe(t.toISOString());
    expect(dueAtFrom(t, 7).toISOString()).toBe("2026-12-25T23:59:59.999Z");
    expect(dueAtFrom(t, 90).getTime() - t.getTime()).toBe(90 * 86_400_000);
  });
});

describe("deposits", () => {
  const p = (over: Partial<{ id: string; kind: "DEPOSIT" | "PAYMENT"; status: "PENDING" | "SUCCEEDED" | "FAILED" | "REFUNDED"; invoiceId: string | null }>) => ({
    id: "p", kind: "DEPOSIT" as const, status: "SUCCEEDED" as const, invoiceId: null, amountMinor: 100, refundedMinor: 0, ...over,
  });
  it("carries unattached, non-failed deposits only", () => {
    const rows = [p({ id: "a" }), p({ id: "b", status: "PENDING" }), p({ id: "c", status: "FAILED" }), p({ id: "d", invoiceId: "x" }), p({ id: "e", kind: "PAYMENT" })];
    expect(depositsToCarry(rows).map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("snapshot from an accepted quote", () => {
  it("copies lines in order with the quote's totals, to the centavo", () => {
    const q = storedQuote();
    const s = snapshotFromQuote(q);
    expect(s.lines.map((l) => [l.sort, l.description, l.quantity, l.unitPriceMinor, l.lineTotalMinor, l.priceItemId])).toEqual([
      [0, "Regular clean (2 bedroom)", 2, 250_000, 500_000, PI],
      [1, "Balcony", 1, 33_333, 33_333, null],
    ]);
    expect([s.totals.subtotalMinor, s.totals.taxMinor, s.totals.totalMinor]).toEqual([q.subtotalMinor, q.taxMinor, q.totalMinor]);
    expect(s.totals).toEqual(computeInvoiceTotals({ lines: s.lines, discountMinor: 0 }));
    expect(s.vatRateBps).toBe(1200);
    expect(s.discountReason).toBeNull();
  });
  it("keeps the discount and its reason", () => {
    const s = snapshotFromQuote(storedQuote(50_000, "Loyal customer"));
    expect([s.discountMinor, s.discountReason]).toEqual([50_000, "Loyal customer"]);
  });
  it("a deposit becomes paid; a 100% deposit leaves nothing due", () => {
    const q = storedQuote();
    const s = snapshotFromQuote(q, [{ status: "SUCCEEDED", amountMinor: 30_000, refundedMinor: 0 }, { status: "PENDING", amountMinor: 999, refundedMinor: 0 }]);
    expect([s.totals.paidMinor, s.totals.amountDueMinor]).toEqual([30_000, q.totalMinor - 30_000]);
    expect(snapshotFromQuote(q, [{ status: "SUCCEEDED", amountMinor: q.totalMinor, refundedMinor: 0 }]).totals.amountDueMinor).toBe(0);
  });
  it.each([
    ["unreadable lines", { ...storedQuote(), lines: [{ nope: 1 }] }],
    ["not an array", { ...storedQuote(), lines: "x" }],
    ["a line that does not add up", { ...storedQuote(), lines: [{ ...quoteLines[0]!, totalMinor: 1 }, quoteLines[1]!] }],
    ["stored totals one centavo off", { ...storedQuote(), totalMinor: storedQuote().totalMinor + 1 }],
    ["stored tax off", { ...storedQuote(), taxMinor: 0 }],
    ["a discount without a reason", storedQuote(100, null)],
    ["a discount above the subtotal", { ...storedQuote(), discountMinor: 10_000_000 }],
  ])("refuses %s (never a wrong number)", (_n, q) => {
    expect(() => snapshotFromQuote(q)).toThrow(QuoteSnapshotError);
  });
  it("a price item that no longer exists keeps the line and loses only the link", () => {
    const s = snapshotFromQuote(storedQuote());
    expect(dropMissingPriceItems(s.lines, new Set()).map((l) => l.priceItemId)).toEqual([null, null]);
    expect(dropMissingPriceItems(s.lines, new Set([PI]))[0]?.priceItemId).toBe(PI);
  });
  it("manager lines are stored in the order given", () => {
    expect(draftLinesFromResolved([{ priceItemId: null, description: "Oven", qty: 3, unitPriceMinor: 10, totalMinor: 30 }])).toEqual([
      { priceItemId: null, description: "Oven", quantity: 3, unitPriceMinor: 10, lineTotalMinor: 30, sort: 0 },
    ]);
  });
});

describe("mapper", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  const base: InvoiceRow = {
    id: "0f000000-0000-4000-8000-000000000011", companyId: "0f000000-0000-4000-8000-000000000012", cityId: "0f000000-0000-4000-8000-000000000013",
    jobId: "0f000000-0000-4000-8000-000000000014", customerId: "0f000000-0000-4000-8000-000000000015", quoteId: null, number: "INV-000007",
    status: "PART_PAID", currency: "PHP", subtotalMinor: 1000, discountMinor: 100, discountReason: "Loyal", vatRateBps: 1200, taxMinor: 108, totalMinor: 1008,
    paidMinor: 300, issuedAt: new Date("2026-12-01T00:00:00Z"), dueAt: new Date("2026-12-08T00:00:00Z"), paidAt: null, lastReminderAt: null,
    voidedAt: null, voidReason: null, createdAt: new Date("2026-11-30T00:00:00Z"), updatedAt: new Date(), deletedAt: null,
  };
  const line: InvoiceLineRow = { id: "0f000000-0000-4000-8000-000000000021", companyId: base.companyId, cityId: base.cityId, invoiceId: base.id, priceItemId: null, description: "Clean", quantity: 2, unitPriceMinor: 500, lineTotalMinor: 1000, sort: 0 };
  const pay: PaymentRow = {
    id: "0f000000-0000-4000-8000-000000000031", companyId: base.companyId, cityId: base.cityId, invoiceId: base.id, quoteId: null, kind: "DEPOSIT", currency: "PHP",
    status: "SUCCEEDED", method: "CARD", amountMinor: 300, refundedMinor: 0, providerRef: "pi_secret_ref", providerEventId: "evt_1", paidAt: new Date("2026-12-02T00:00:00Z"),
    providerIntentRef: null, providerUrl: null, providerExpiresAt: null, failureCode: null, reference: null, createdById: null, idempotencyKey: null, requestHash: null,
    createdAt: new Date("2026-12-02T00:00:00Z"), updatedAt: new Date(),
  };
  const row = { ...base, customer: { name: "Teresa Villanueva" }, job: { reference: "JOB-000042" }, company: { name: "Lumbayan Demo Cleaning Co." }, lines: [line], payments: [pay] };

  it("list item: overdue is derived, the contract parses it", () => {
    const item = toInvoice(row, now);
    expect(item).toMatchObject({ number: "INV-000007", customerName: "Teresa Villanueva", jobReference: "JOB-000042", isOverdue: true, currency: "PHP" });
    expect(InvoiceSchema.strict().parse(item)).toEqual(item);
    expect(toInvoice({ ...row, status: "PAID", paidMinor: 1008 }, now).isOverdue).toBe(false);
    expect(toInvoice({ ...row, job: null }, now).jobReference).toBeNull();
  });
  it("list item: amountDueMinor is total - paid (never negative) and equals the detail's computeInvoiceTotals value", () => {
    expect(toInvoice(row, now).amountDueMinor).toBe(708);
    expect(toInvoice(row, now).amountDueMinor).toBe(toInvoiceDetail(row, now).amountDueMinor);
    expect(toInvoice({ ...row, status: "PAID", paidMinor: 1008 }, now).amountDueMinor).toBe(0);
    expect(toInvoice({ ...row, status: "PAID", paidMinor: 2000 }, now).amountDueMinor).toBe(0); // overpaid: credit, not a negative due
    expect(toInvoice({ ...row, status: "DRAFT", paidMinor: 0 }, now).amountDueMinor).toBe(1008);
  });
  it("detail: the company's display name only (nothing else of the company)", () => {
    const d = toInvoiceDetail(row, now);
    expect(d.companyName).toBe("Lumbayan Demo Cleaning Co.");
    expect(Object.keys(d).filter((k) => k.startsWith("company"))).toEqual(["companyName"]);
  });
  it("detail: amount due and credit from the shared totals; never the provider reference", () => {
    const d = toInvoiceDetail(row, now);
    expect([d.amountDueMinor, d.creditMinor]).toEqual([708, 0]);
    expect(InvoiceDetailSchema.strict().parse(d)).toEqual(d);
    const text = JSON.stringify(d);
    expect(text).not.toContain("pi_secret_ref");
    expect(text).not.toContain("evt_1");
    expect(toPayment(pay)).not.toHaveProperty("providerRef");
  });
  it("detail: lines come back in sort order", () => {
    const l2 = { ...line, id: "0f000000-0000-4000-8000-000000000022", sort: 1, description: "Second", quantity: 1, lineTotalMinor: 500, unitPriceMinor: 500 };
    const d = toInvoiceDetail({ ...row, subtotalMinor: 1500, lines: [l2, line], discountMinor: 0, discountReason: null, taxMinor: 180, totalMinor: 1680 }, now);
    expect(d.lines.map((l) => l.sort)).toEqual([0, 1]);
  });
});
