import { describe, expect, it } from "vitest";
import {
  CreateInvoiceFromJobInput,
  CreateRefundInput,
  INVOICE_MAX_LINES,
  InvoiceDetail,
  InvoiceListQuery,
  MAX_MONEY_MINOR,
  PaymentKind,
  Phase4ProblemCode,
  RecordPaymentInput,
  RefundKind,
  RefundStatus,
  SelfBillingInvoice,
  SelfBillingLine,
  SelfBillingStatus,
  SendInvoiceInput,
  VAT_RATE_BPS,
  VoidInvoiceInput,
  computeInvoiceTotals,
  computeQuoteMoney,
  Invoice,
  invoiceAmountDue,
  invoiceLinesFromQuote,
  invoiceStatusAfterPayments,
  paymentNetMinor,
  type InvoicePaymentInput,
  type QuoteLine,
} from "./index.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T0 = "2026-12-18T01:00:00.000Z";
const line = (quantity: number, unitPriceMinor: number) => ({ quantity, unitPriceMinor });
const paid = (amountMinor: number, refundedMinor = 0): InvoicePaymentInput => ({ status: "SUCCEEDED", amountMinor, refundedMinor });

/** Independent oracle for VAT: BigInt, half away from zero. Shares no code with money.ts. */
function vatOracle(net: number, bps: number): number {
  const n = BigInt(net) * BigInt(bps);
  const q = n / 10_000n;
  const r = n % 10_000n;
  return Number(r * 2n >= 10_000n ? q + 1n : q);
}

/** Deterministic PRNG (mulberry32) so the property checks are repeatable. */
function rng(seed: number) {
  let a = seed >>> 0;
  return (max: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) % (max + 1)) as number;
  };
}

describe("Phase 4 enums (proposed DB enums, mirrored by the db migration)", () => {
  it.each([
    [PaymentKind, ["DEPOSIT", "PAYMENT"]],
    [RefundKind, ["REFUND", "CHARGEBACK"]],
    [RefundStatus, ["PENDING", "SUCCEEDED", "FAILED"]],
    [SelfBillingStatus, ["DRAFT", "ISSUED", "PAID"]],
  ] as const)("%#", (schema, values) => expect(schema.options).toEqual(values));

  it("lists the Phase 4 problem codes", () => {
    for (const c of ["job_not_done", "job_has_invoice", "invoice_frozen", "invoice_has_payments", "payment_exceeds_balance", "webhook_signature_invalid", "invoice_has_pending_payment"]) {
      expect(Phase4ProblemCode.safeParse(c).success).toBe(true);
    }
  });
});

describe("computeInvoiceTotals: lines + 12% VAT - discount, minus payments", () => {
  it("adds VAT on the discounted subtotal and takes off a deposit", () => {
    const t = computeInvoiceTotals({ lines: [line(2, 150_000), line(1, 50_000)], discountMinor: 50_000, payments: [paid(91_200)] });
    expect(t.subtotalMinor).toBe(350_000);
    expect(t.taxMinor).toBe(36_000); // 12% of 300 000
    expect(t.totalMinor).toBe(336_000);
    expect(t.vatRateBps).toBe(VAT_RATE_BPS);
    expect(t.paidMinor).toBe(91_200);
    expect(t.amountDueMinor).toBe(244_800);
    expect(t.creditMinor).toBe(0);
  });

  describe("rounding: half away from zero, once per invoice", () => {
    it.each([
      [4, 0], // 0.48
      [5, 1], // 0.60
      [104, 12], // 12.48
      [1046, 126], // 125.52
      [1_000_001, 120_000], // 120000.12
    ])("VAT on %i is %i", (net, tax) => {
      expect(computeInvoiceTotals({ lines: [line(1, net)] }).taxMinor).toBe(tax);
    });

    it("rounds an exact half up (5% of 10 = 0.5 -> 1, 5% of 30 = 1.5 -> 2)", () => {
      expect(computeInvoiceTotals({ lines: [line(1, 10)], vatRateBps: 500 }).taxMinor).toBe(1);
      expect(computeInvoiceTotals({ lines: [line(1, 30)], vatRateBps: 500 }).taxMinor).toBe(2);
    });

    it("never meets an exact half at 12% (12n mod 100 is never 50), so the half rule only matters for other rates", () => {
      for (let net = 0; net < 10_000; net++) expect((net * 1200) % 10_000).not.toBe(5_000);
    });

    it("taxes the invoice, not each line: three lines of 4 centavos carry 1 centavo of VAT, not 0", () => {
      const t = computeInvoiceTotals({ lines: [line(1, 4), line(1, 4), line(1, 4)] });
      expect(t.subtotalMinor).toBe(12);
      expect(t.taxMinor).toBe(1); // 1.44 on 12; per line it would be 0 + 0 + 0
    });
  });

  it("handles zero lines", () => {
    expect(computeInvoiceTotals({ lines: [] })).toEqual({
      lineTotalsMinor: [],
      subtotalMinor: 0,
      discountMinor: 0,
      taxMinor: 0,
      totalMinor: 0,
      vatRateBps: VAT_RATE_BPS,
      paidMinor: 0,
      amountDueMinor: 0,
      creditMinor: 0,
    });
  });

  it("refuses a discount larger than the subtotal (a total is never negative), allows one equal to it", () => {
    expect(() => computeInvoiceTotals({ lines: [line(1, 100)], discountMinor: 101 })).toThrow(RangeError);
    expect(() => computeInvoiceTotals({ lines: [line(1, 100)], discountMinor: -1 })).toThrow(RangeError);
    const t = computeInvoiceTotals({ lines: [line(1, 100)], discountMinor: 100 });
    expect([t.taxMinor, t.totalMinor, t.amountDueMinor]).toEqual([0, 0, 0]);
  });

  it("turns a deposit larger than the total into a credit, never a negative amount due", () => {
    const t = computeInvoiceTotals({ lines: [line(1, 10_000)], payments: [paid(20_000)] });
    expect(t.totalMinor).toBe(11_200);
    expect(t.amountDueMinor).toBe(0);
    expect(t.creditMinor).toBe(8_800);
  });

  it("is settled exactly when paid equals the total", () => {
    const t = computeInvoiceTotals({ lines: [line(1, 10_000)], payments: [paid(5_000), paid(6_200)] });
    expect([t.amountDueMinor, t.creditMinor]).toEqual([0, 0]);
  });

  describe("which payments count", () => {
    it("ignores PENDING and FAILED, counts SUCCEEDED less refunds, REFUNDED as nothing", () => {
      const t = computeInvoiceTotals({
        lines: [line(1, 100_000)],
        payments: [
          { status: "PENDING", amountMinor: 50_000 },
          { status: "FAILED", amountMinor: 50_000 },
          { status: "SUCCEEDED", amountMinor: 30_000, refundedMinor: 10_000 },
          { status: "REFUNDED", amountMinor: 40_000, refundedMinor: 40_000 },
        ],
      });
      expect(t.paidMinor).toBe(20_000);
      expect(t.amountDueMinor).toBe(92_000);
    });

    it.each<[string, InvoicePaymentInput]>([
      ["a zero amount", { status: "SUCCEEDED", amountMinor: 0 }],
      ["a fractional amount", { status: "SUCCEEDED", amountMinor: 10.5 }],
      ["a fractional refund", { status: "SUCCEEDED", amountMinor: 100, refundedMinor: 0.5 }],
      ["a refund above the amount", { status: "SUCCEEDED", amountMinor: 100, refundedMinor: 101 }],
      ["a REFUNDED payment not fully refunded", { status: "REFUNDED", amountMinor: 100, refundedMinor: 50 }],
      ["a SUCCEEDED payment refunded in full (it must be REFUNDED)", { status: "SUCCEEDED", amountMinor: 100, refundedMinor: 100 }],
      ["a refund on a PENDING payment", { status: "PENDING", amountMinor: 100, refundedMinor: 1 }],
      ["an amount above the column", { status: "SUCCEEDED", amountMinor: MAX_MONEY_MINOR + 1 }],
    ])("refuses %s", (_, p) => {
      expect(() => paymentNetMinor(p)).toThrow(RangeError);
      expect(() => computeInvoiceTotals({ lines: [], payments: [p] })).toThrow(RangeError);
    });
  });

  describe("large values and overflow", () => {
    it("accepts the largest subtotal whose total still fits the integer column", () => {
      // s + round(0.12 s) <= 2 147 483 647  ->  s = 1 917 396 113 gives total 2 147 483 647 exactly
      const t = computeInvoiceTotals({ lines: [line(1, 1_917_396_113)] });
      expect(t.totalMinor).toBe(MAX_MONEY_MINOR);
      expect(() => computeInvoiceTotals({ lines: [line(1, 1_917_396_114)] })).toThrow(RangeError);
    });
    it("refuses a line, subtotal or paid sum above the column maximum", () => {
      expect(() => computeInvoiceTotals({ lines: [line(2, MAX_MONEY_MINOR)] })).toThrow(RangeError);
      expect(() => computeInvoiceTotals({ lines: [line(1, MAX_MONEY_MINOR), line(1, 1)], vatRateBps: 0 })).toThrow(RangeError);
      expect(() => computeInvoiceTotals({ lines: [], payments: [paid(MAX_MONEY_MINOR), paid(1)] })).toThrow(RangeError);
    });
    it("refuses fractions, non-numbers and too many lines", () => {
      expect(() => computeInvoiceTotals({ lines: [line(1.5, 100)] })).toThrow(RangeError);
      expect(() => computeInvoiceTotals({ lines: [line(1, 99.99)] })).toThrow(RangeError);
      expect(() => computeInvoiceTotals({ lines: [line(1, Number.NaN)] })).toThrow(RangeError);
      expect(() => computeInvoiceTotals({ lines: [line(1, 100)], discountMinor: 0.5 })).toThrow(RangeError);
      expect(() => computeInvoiceTotals({ lines: Array.from({ length: INVOICE_MAX_LINES + 1 }, () => line(1, 1)) })).toThrow(RangeError);
    });
  });

  it("properties hold for 2 000 random invoices (sum of parts, oracle VAT, quote agreement)", () => {
    const r = rng(20261218);
    for (let i = 0; i < 2_000; i++) {
      const lines = Array.from({ length: r(INVOICE_MAX_LINES) }, () => line(1 + r(20), r(5_000_000)));
      const subtotal = lines.reduce((s, l) => s + l.quantity * l.unitPriceMinor, 0);
      const discountMinor = subtotal === 0 ? 0 : r(subtotal);
      const vatRateBps = i % 5 === 0 ? r(10_000) : VAT_RATE_BPS;
      const payments = Array.from({ length: r(4) }, () => {
        const amountMinor = 1 + r(3_000_000);
        const status = (["PENDING", "SUCCEEDED", "FAILED", "SUCCEEDED"] as const)[r(3)]!;
        return { status, amountMinor, refundedMinor: status === "SUCCEEDED" ? r(amountMinor - 1) : 0 };
      });
      let t;
      try {
        t = computeInvoiceTotals({ lines, discountMinor, vatRateBps, payments });
      } catch (e) {
        // only an over-the-column subtotal or total may throw here
        expect(e).toBeInstanceOf(RangeError);
        const total = subtotal - discountMinor + vatOracle(subtotal - discountMinor, vatRateBps);
        expect(Math.max(subtotal, total)).toBeGreaterThan(MAX_MONEY_MINOR);
        continue;
      }
      for (const v of [...t.lineTotalsMinor, t.subtotalMinor, t.taxMinor, t.totalMinor, t.paidMinor, t.amountDueMinor, t.creditMinor]) {
        expect(Number.isSafeInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
      }
      expect(t.subtotalMinor).toBe(t.lineTotalsMinor.reduce((s, v) => s + v, 0));
      expect(t.taxMinor).toBe(vatOracle(t.subtotalMinor - t.discountMinor, vatRateBps));
      expect(t.totalMinor).toBe(t.subtotalMinor + t.taxMinor - t.discountMinor);
      expect(t.paidMinor).toBe(payments.filter((p) => p.status === "SUCCEEDED").reduce((s, p) => s + p.amountMinor - p.refundedMinor, 0));
      expect(t.amountDueMinor - t.creditMinor).toBe(t.totalMinor - t.paidMinor);
      expect(t.amountDueMinor === 0 || t.creditMinor === 0).toBe(true);

      const q = computeQuoteMoney({ lines: lines.map((l) => ({ qty: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor, vatRateBps });
      expect([t.subtotalMinor, t.taxMinor, t.totalMinor]).toEqual([q.subtotalMinor, q.taxMinor, q.totalMinor]);
    }
  });
});

describe("invoiceStatusAfterPayments", () => {
  it.each([
    ["SENT", 1000, 0, "SENT"],
    ["SENT", 1000, 1, "PART_PAID"],
    ["SENT", 1000, 999, "PART_PAID"],
    ["SENT", 1000, 1000, "PAID"],
    ["SENT", 1000, 1500, "PAID"], // overpaid: PAID, the credit is flagged by reconciliation
    ["PART_PAID", 1000, 1000, "PAID"],
    ["PAID", 1000, 400, "PART_PAID"], // partial refund
    ["PAID", 1000, 0, "SENT"], // full refund or chargeback
    ["SENT", 0, 0, "PAID"], // a zero invoice is settled once sent
    ["DRAFT", 1000, 300, "DRAFT"], // a carried deposit does not send the invoice
    ["VOID", 1000, 0, "VOID"],
  ] as const)("%s, total %i, paid %i -> %s", (status, total, paidMinor, next) => {
    expect(invoiceStatusAfterPayments(status, total, paidMinor)).toBe(next);
  });
  it("refuses negative or fractional amounts", () => {
    expect(() => invoiceStatusAfterPayments("SENT", 1000, -1)).toThrow(RangeError);
    expect(() => invoiceStatusAfterPayments("SENT", 10.5, 0)).toThrow(RangeError);
  });
});

describe("invoiceLinesFromQuote (the snapshot)", () => {
  const quoteLines: QuoteLine[] = [
    { priceItemId: id(1), description: "Deep clean, 3 bedrooms", qty: 1, unitPriceMinor: 450_000, totalMinor: 450_000 },
    { priceItemId: null, description: "Balcony", qty: 2, unitPriceMinor: 35_050, totalMinor: 70_100 },
  ];

  it("copies every line in order, and the invoice totals equal the quote totals", () => {
    const lines = invoiceLinesFromQuote(quoteLines);
    expect(lines).toEqual([
      { priceItemId: id(1), description: "Deep clean, 3 bedrooms", quantity: 1, unitPriceMinor: 450_000, lineTotalMinor: 450_000, sort: 0 },
      { priceItemId: null, description: "Balcony", quantity: 2, unitPriceMinor: 35_050, lineTotalMinor: 70_100, sort: 1 },
    ]);
    const inv = computeInvoiceTotals({ lines, discountMinor: 20_100 });
    const quote = computeQuoteMoney({ lines: quoteLines, discountMinor: 20_100 });
    expect(inv.totalMinor).toBe(quote.totalMinor);
    expect(inv.taxMinor).toBe(quote.taxMinor);
  });

  it("refuses a stored quote line that does not add up", () => {
    expect(() => invoiceLinesFromQuote([{ ...quoteLines[1]!, totalMinor: 70_000 }])).toThrow(RangeError);
  });
});

describe("invoice input schemas", () => {
  it("CreateInvoiceFromJobInput: just the job when a quote exists; strict; lines bounded; a discount needs lines", () => {
    expect(CreateInvoiceFromJobInput.parse({ jobId: id(1) })).toEqual({ jobId: id(1) });
    expect(CreateInvoiceFromJobInput.safeParse({ jobId: id(1), totalMinor: 1 }).success).toBe(false);
    expect(CreateInvoiceFromJobInput.safeParse({ jobId: id(1), discountMinor: 100 }).success).toBe(false);
    expect(CreateInvoiceFromJobInput.safeParse({ jobId: id(1), lines: [] }).success).toBe(false);
    expect(
      CreateInvoiceFromJobInput.safeParse({ jobId: id(1), lines: Array.from({ length: INVOICE_MAX_LINES + 1 }, () => ({ priceItemId: id(2), qty: 1 })) }).success,
    ).toBe(false);
    expect(
      CreateInvoiceFromJobInput.safeParse({
        jobId: id(1),
        lines: [{ description: "Extra hour", unitPriceMinor: 50_000, qty: 1 }],
        discountMinor: 5_000,
        discountReason: "Loyal customer",
      }).success,
    ).toBe(true);
    expect(CreateInvoiceFromJobInput.safeParse({ jobId: id(1), lines: [{ description: "x", unitPriceMinor: 10.5, qty: 1 }] }).success).toBe(false);
  });

  it("SendInvoiceInput defaults to 7 days and caps at 90", () => {
    expect(SendInvoiceInput.parse({})).toEqual({ dueInDays: 7 });
    expect(SendInvoiceInput.parse({ dueInDays: 0 })).toEqual({ dueInDays: 0 });
    expect(SendInvoiceInput.safeParse({ dueInDays: 91 }).success).toBe(false);
  });

  it("VoidInvoiceInput trims, needs 3 characters and refuses a NUL", () => {
    expect(VoidInvoiceInput.parse({ reason: "  Wrong customer  " })).toEqual({ reason: "Wrong customer" });
    expect(VoidInvoiceInput.safeParse({ reason: "  ab " }).success).toBe(false);
    expect(VoidInvoiceInput.safeParse({ reason: "bad\u0000reason" }).success).toBe(false);
    expect(VoidInvoiceInput.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
  });

  it("InvoiceListQuery coerces paging and reads overdue as a strict true/false", () => {
    expect(InvoiceListQuery.parse({ page: "2", overdue: "false" })).toEqual({ page: 2, pageSize: 25, overdue: false });
    expect(InvoiceListQuery.parse({ overdue: "true" }).overdue).toBe(true);
    expect(InvoiceListQuery.safeParse({ overdue: "yes" }).success).toBe(false);
    expect(InvoiceListQuery.safeParse({ pageSize: "101" }).success).toBe(false);
    expect(InvoiceListQuery.safeParse({ status: "OVERDUE" }).success).toBe(false);
  });

  it("RecordPaymentInput (4b): no cards, whole positive centavos, no NUL", () => {
    const ok = { amountMinor: 10_000, method: "CASH", receivedAt: T0 };
    expect(RecordPaymentInput.safeParse(ok).success).toBe(true);
    expect(RecordPaymentInput.safeParse({ ...ok, method: "CARD" }).success).toBe(false);
    expect(RecordPaymentInput.safeParse({ ...ok, amountMinor: 0 }).success).toBe(false);
    expect(RecordPaymentInput.safeParse({ ...ok, amountMinor: 100.5 }).success).toBe(false);
    expect(RecordPaymentInput.safeParse({ ...ok, reference: "a\u0000b" }).success).toBe(false);
    expect(RecordPaymentInput.safeParse({ ...ok, status: "SUCCEEDED" }).success).toBe(false);
  });

  it("CreateRefundInput (4b) needs an amount and a reason", () => {
    expect(CreateRefundInput.safeParse({ amountMinor: 100, reason: "Broken vase" }).success).toBe(true);
    expect(CreateRefundInput.safeParse({ amountMinor: 100 }).success).toBe(false);
  });
});

describe("response schemas", () => {
  it("InvoiceDetail accepts a sent invoice with a deposit", () => {
    const detail = {
      id: id(10),
      number: "INV-000001",
      customerName: "Mara Santos",
      cityId: id(2),
      status: "PART_PAID",
      isOverdue: false,
      currency: "PHP",
      subtotalMinor: 100_000,
      discountMinor: 0,
      taxMinor: 12_000,
      totalMinor: 112_000,
      paidMinor: 33_600,
      issuedAt: T0,
      dueAt: T0,
      paidAt: null,
      jobReference: "JOB-000001",
      lastReminderAt: null,
      customerId: id(3),
      jobId: id(4),
      quoteId: id(5),
      vatRateBps: 1200,
      discountReason: null,
      amountDueMinor: 78_400,
      creditMinor: 0,
      lines: [{ id: id(6), priceItemId: null, description: "Standard clean", quantity: 1, unitPriceMinor: 100_000, lineTotalMinor: 100_000, sort: 0 }],
      payments: [
        { id: id(7), invoiceId: id(10), quoteId: id(5), kind: "DEPOSIT", status: "SUCCEEDED", method: "CARD", currency: "PHP", amountMinor: 33_600, refundedMinor: 0, paidAt: T0, createdAt: T0 },
      ],
      voidedAt: null,
      voidReason: null,
      createdAt: T0,
    };
    expect(InvoiceDetail.safeParse(detail).success).toBe(true);
    expect(InvoiceDetail.safeParse({ ...detail, amountDueMinor: -1 }).success).toBe(false);
    expect(InvoiceDetail.safeParse({ ...detail, totalMinor: 112_000.5 }).success).toBe(false);
  });

  it("a self-billing invoice (4c) cannot carry a customer price: strict schemas refuse it", () => {
    const l = { jobId: id(1), jobReference: "JOB-000001", completedAt: T0, description: "Standard clean", payoutMinor: 40_000 };
    expect(SelfBillingLine.safeParse(l).success).toBe(true);
    expect(SelfBillingLine.safeParse({ ...l, priceMinor: 112_000 }).success).toBe(false);
    const inv = {
      id: id(2),
      number: "SB-000001",
      payeeId: id(3),
      payRunId: id(4),
      cityId: id(5),
      status: "ISSUED",
      currency: "PHP",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-15",
      lines: [l],
      totalPayoutMinor: 40_000,
      issuedAt: T0,
      paidAt: null,
    };
    expect(SelfBillingInvoice.safeParse(inv).success).toBe(true);
    expect(SelfBillingInvoice.safeParse({ ...inv, customerName: "Mara Santos" }).success).toBe(false);
  });
});

describe("invoiceAmountDue: the split computeInvoiceTotals uses, and the list's amount due", () => {
  it("owed, settled and overpaid", () => {
    expect(invoiceAmountDue(1008, 300)).toEqual({ amountDueMinor: 708, creditMinor: 0 });
    expect(invoiceAmountDue(1008, 1008)).toEqual({ amountDueMinor: 0, creditMinor: 0 });
    expect(invoiceAmountDue(1008, 2000)).toEqual({ amountDueMinor: 0, creditMinor: 992 });
    expect(invoiceAmountDue(0, 0)).toEqual({ amountDueMinor: 0, creditMinor: 0 });
  });
  it("refuses a fraction, a negative or an amount above the column", () => {
    for (const [t, p] of [[1.5, 0], [-1, 0], [0, -1], [MAX_MONEY_MINOR + 1, 0], [0, Number.NaN]]) expect(() => invoiceAmountDue(t!, p!)).toThrow(RangeError);
  });
  it("always agrees with computeInvoiceTotals (property check)", () => {
    const r = rng(4242);
    for (let i = 0; i < 300; i++) {
      const lines = Array.from({ length: 1 + r(5) }, () => line(1 + r(4), r(500_000)));
      const t0 = computeInvoiceTotals({ lines });
      const payments = Array.from({ length: r(3) }, () => paid(1 + r(Math.max(1, t0.totalMinor))));
      const t = computeInvoiceTotals({ lines, payments });
      expect(invoiceAmountDue(t.totalMinor, t.paidMinor)).toEqual({ amountDueMinor: t.amountDueMinor, creditMinor: t.creditMinor });
    }
  });
});

describe("additive contract fields (2026-12-19)", () => {
  it("Invoice.amountDueMinor and InvoiceDetail.companyName are optional, so items without them still parse", () => {
    expect(Invoice.shape.amountDueMinor.safeParse(undefined).success).toBe(true);
    expect(Invoice.shape.amountDueMinor.safeParse(-1).success).toBe(false);
    expect(InvoiceDetail.shape.companyName.safeParse(undefined).success).toBe(true);
    expect(InvoiceDetail.shape.amountDueMinor.safeParse(undefined).success).toBe(false); // the detail's was required already and stays so
  });
});
