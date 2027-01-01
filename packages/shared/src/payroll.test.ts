import { describe, expect, it } from "vitest";
import {
  ApprovePayStatementInput,
  areTiersValid,
  BuildPayRunInput,
  chooseCommissionRule,
  commissionDueMinor,
  commissionForJobMinor,
  commissionRulesOverlap,
  CreateCommissionRuleInput,
  MAX_MONEY_MINOR,
  MyPayLine,
  PayAdjustmentInput,
  payLineDelta,
  payPeriodFor,
  splitCommission,
  statementTotals,
} from "./index.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TIERS = [
  { fromMinor: 0, toMinor: 100_000, rateBps: 200 },
  { fromMinor: 100_000, toMinor: null, rateBps: 350 },
];

describe("commissionForJobMinor", () => {
  it.each([
    ["10% of 2,000 pesos", { kind: "PERCENT", rateBps: 1000 }, 200_000, 20_000],
    ["half a centavo rounds up", { kind: "PERCENT", rateBps: 1000 }, 5, 1],
    ["just under half rounds down", { kind: "PERCENT", rateBps: 1000 }, 4, 0],
    ["zero base", { kind: "PERCENT", rateBps: 1000 }, 0, 0],
    ["the largest amount at 100%", { kind: "PERCENT", rateBps: 10_000 }, MAX_MONEY_MINOR, MAX_MONEY_MINOR],
    ["flat ignores the base", { kind: "FLAT", flatMinor: 10_000 }, 1, 10_000],
    ["exactly at the tier edge", { kind: "TIERED", tiers: TIERS }, 100_000, 2_000],
    ["only the slice above pays the higher rate", { kind: "TIERED", tiers: TIERS }, 200_000, 5_500],
    ["slices are summed, then rounded once", { kind: "TIERED", tiers: [{ fromMinor: 0, toMinor: 3, rateBps: 1000 }, { fromMinor: 3, toMinor: null, rateBps: 1000 }] }, 5, 1],
  ] as const)("%s", (_name, terms, base, want) => {
    expect(commissionForJobMinor(terms, base)).toBe(want);
  });

  it("refuses fractions, negatives and bad rates", () => {
    expect(() => commissionForJobMinor({ kind: "PERCENT", rateBps: 1000 }, 1.5)).toThrow(RangeError);
    expect(() => commissionForJobMinor({ kind: "PERCENT", rateBps: 1000 }, -1)).toThrow(RangeError);
    expect(() => commissionForJobMinor({ kind: "PERCENT", rateBps: 10_001 }, 1)).toThrow(RangeError);
  });

  it("refuses tiers with a gap, an overlap, a wrong start or a closed end", () => {
    expect(areTiersValid(TIERS)).toBe(true);
    for (const bad of [
      [],
      [{ fromMinor: 1, toMinor: null, rateBps: 1 }],
      [{ fromMinor: 0, toMinor: 10, rateBps: 1 }],
      [{ fromMinor: 0, toMinor: 10, rateBps: 1 }, { fromMinor: 11, toMinor: null, rateBps: 1 }],
      [{ fromMinor: 0, toMinor: 10, rateBps: 1 }, { fromMinor: 9, toMinor: null, rateBps: 1 }],
      [{ fromMinor: 0, toMinor: null, rateBps: 1 }, { fromMinor: 0, toMinor: null, rateBps: 1 }],
    ])
      expect(areTiersValid(bad)).toBe(false);
  });
});

describe("splitCommission", () => {
  it("gives spare centavos to the lead first, then by user id, whatever the input order", () => {
    const crew = [{ userId: "a", isLead: false }, { userId: "b", isLead: false }, { userId: "c", isLead: true }];
    const want = [{ userId: "c", amountMinor: 34 }, { userId: "a", amountMinor: 34 }, { userId: "b", amountMinor: 33 }];
    expect(splitCommission(101, crew)).toEqual(want);
    expect(splitCommission(101, [...crew].reverse())).toEqual(want);
  });

  it("always adds up, for any amount and crew size", () => {
    for (let n = 1; n <= 9; n++) {
      const crew = Array.from({ length: n }, (_, i) => ({ userId: String(i), isLead: i === 0 }));
      for (const amount of [0, 1, 2, 7, 99, 100, 20_001, MAX_MONEY_MINOR]) {
        const shares = splitCommission(amount, crew).map((s) => s.amountMinor);
        expect(shares.reduce((a, b) => a + b, 0)).toBe(amount);
        expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("no crew is nobody paid; the same person twice is refused", () => {
    expect(splitCommission(100, [])).toEqual([]);
    expect(() => splitCommission(100, [{ userId: "a", isLead: true }, { userId: "a", isLead: false }])).toThrow(RangeError);
  });
});

describe("refunds: due now minus already approved", () => {
  const total = 224_000;
  const next = (paidMinor: number, already: number) => payLineDelta("COMMISSION", commissionDueMinor(10_000, { totalMinor: total, paidMinor }), already);

  it("pays, deducts a partial refund, a full one, and pays again after a repayment; a repeat adds nothing", () => {
    let approved = 0;
    for (const [paid, want] of [
      [224_000, { kind: "COMMISSION", amountMinor: 10_000 }],
      [224_000, null],
      [168_000, { kind: "REFUND_DEDUCTION", amountMinor: -2_500 }],
      [168_000, null],
      [0, { kind: "REFUND_DEDUCTION", amountMinor: -7_500 }],
      [224_000, { kind: "COMMISSION", amountMinor: 10_000 }],
    ] as const) {
      const line = next(paid, approved);
      expect(line).toEqual(want);
      approved += line?.amountMinor ?? 0;
    }
    expect(approved).toBe(10_000);
  });

  it("overpaid and zero-total invoices are worth the full share; huge amounts stay exact", () => {
    expect(commissionDueMinor(10_000, { totalMinor: total, paidMinor: total + 1 })).toBe(10_000);
    expect(commissionDueMinor(10_000, { totalMinor: 0, paidMinor: 0 })).toBe(10_000);
    // 2147483647 x 2147483645 / 2147483647: lost precision if done in floats.
    expect(commissionDueMinor(MAX_MONEY_MINOR, { totalMinor: MAX_MONEY_MINOR, paidMinor: MAX_MONEY_MINOR - 2 })).toBe(MAX_MONEY_MINOR - 2);
  });

  it("a subcontractor's changed amount is a correction, never a refund deduction", () => {
    expect(payLineDelta("SUBCONTRACTOR", 50_000, 0)).toEqual({ kind: "SUBCONTRACTOR_PAYOUT", amountMinor: 50_000 });
    expect(payLineDelta("SUBCONTRACTOR", 0, 50_000)).toEqual({ kind: "CORRECTION", amountMinor: -50_000 });
    expect(payLineDelta("SUBCONTRACTOR", 60_000, 50_000)).toEqual({ kind: "CORRECTION", amountMinor: 10_000 });
  });

  it("a payout is never negative; the rest is carried", () => {
    expect(statementTotals([5_000, -8_000])).toEqual({ netMinor: -3_000, payoutMinor: 0, carryMinor: -3_000 });
    expect(statementTotals([5_000, -2_000])).toEqual({ netMinor: 3_000, payoutMinor: 3_000, carryMinor: 0 });
    expect(statementTotals([])).toEqual({ netMinor: 0, payoutMinor: 0, carryMinor: 0 });
  });
});

describe("choosing a rule", () => {
  const MAR = "2026-03-01T00:00:00.000Z";
  const rule = (n: number, o: object = {}) => ({ id: id(n), serviceId: null, role: null, effectiveFrom: "2025-01-01T00:00:00.000Z", effectiveTo: null, ...o });
  const job = { serviceId: id(90), role: "STAFF", completedAt: "2026-02-10T00:00:00.000Z" } as const;

  it("most specific first: service and role, service, role, neither", () => {
    const all = rule(1);
    const role = rule(2, { role: "STAFF" });
    const service = rule(3, { serviceId: id(90) });
    const both = rule(4, { serviceId: id(90), role: "STAFF" });
    expect(chooseCommissionRule([all, role, service, both], job)?.id).toBe(id(4));
    expect(chooseCommissionRule([all, role, service], job)?.id).toBe(id(3));
    expect(chooseCommissionRule([all, role], job)?.id).toBe(id(2));
    expect(chooseCommissionRule([all], job)?.id).toBe(id(1));
    expect(chooseCommissionRule([rule(5, { role: "CITY_MANAGER" }), rule(6, { serviceId: id(91) })], job)).toBeNull();
  });

  it("a rule change only touches jobs completed from its start: start inclusive, end exclusive", () => {
    const old = rule(1, { effectiveTo: MAR });
    const now = rule(2, { effectiveFrom: MAR });
    expect(chooseCommissionRule([old, now], { ...job, completedAt: "2026-02-28T23:59:59.999Z" })?.id).toBe(id(1));
    expect(chooseCommissionRule([old, now], { ...job, completedAt: MAR })?.id).toBe(id(2));
    expect(commissionRulesOverlap(old, now)).toBe(false);
  });

  it("overlap means the same service and role at the same time", () => {
    expect(commissionRulesOverlap(rule(1), rule(2, { effectiveFrom: MAR }))).toBe(true);
    expect(commissionRulesOverlap(rule(1, { effectiveTo: "2026-03-01T00:00:00.001Z" }), rule(2, { effectiveFrom: MAR }))).toBe(true);
    expect(commissionRulesOverlap(rule(1), rule(2, { role: "STAFF" }))).toBe(false);
  });
});

describe("pay periods", () => {
  it.each([
    ["2026-12-01", "2026-12-01", "2026-12-15"],
    ["2026-12-15", "2026-12-01", "2026-12-15"],
    ["2026-12-16", "2026-12-16", "2026-12-31"],
    ["2026-02-28", "2026-02-16", "2026-02-28"],
    ["2028-02-29", "2028-02-16", "2028-02-29"],
    ["2026-04-30", "2026-04-16", "2026-04-30"],
  ])("%s", (date, periodStart, periodEnd) => {
    expect(payPeriodFor(date)).toEqual({ periodStart, periodEnd });
  });
});

describe("schemas", () => {
  it("a person's own line cannot carry a rate, a base or a price", () => {
    const line = { kind: "COMMISSION", amountMinor: 10_000, jobReference: "JOB-000001", serviceName: "Deep clean", completedAt: "2026-12-01T00:00:00.000Z", reason: null };
    expect(MyPayLine.safeParse(line).success).toBe(true);
    for (const leak of ["rateBps", "baseMinor", "basis", "sharedBy", "totalMinor", "customerName"]) {
      expect(MyPayLine.safeParse({ ...line, [leak]: 1 }).success).toBe(false);
    }
  });

  it("inputs", () => {
    const from = { serviceId: null, effectiveFrom: "2027-01-01T00:00:00.000Z" };
    expect(CreateCommissionRuleInput.safeParse({ ...from, role: "STAFF", kind: "PERCENT", rateBps: 1000 }).success).toBe(true);
    expect(CreateCommissionRuleInput.safeParse({ ...from, role: "SUBCONTRACTOR", kind: "PERCENT", rateBps: 1000 }).success).toBe(false);
    expect(CreateCommissionRuleInput.safeParse({ ...from, role: "STAFF", kind: "PERCENT", flatMinor: 1000 }).success).toBe(false);
    expect(CreateCommissionRuleInput.safeParse({ ...from, role: "CITY_MANAGER", kind: "TIERED", tiers: TIERS.slice(1) }).success).toBe(false);
    expect(BuildPayRunInput.safeParse({ cityId: id(1), periodStart: "2026-12-16" }).success).toBe(true);
    expect(BuildPayRunInput.safeParse({ cityId: id(1), periodStart: "2026-12-02" }).success).toBe(false);
    expect(PayAdjustmentInput.safeParse({ amountMinor: -500, reason: "Uniform" }).success).toBe(true);
    expect(PayAdjustmentInput.safeParse({ amountMinor: 0, reason: "Uniform" }).success).toBe(false);
    expect(ApprovePayStatementInput.safeParse({}).success).toBe(false);
  });
});

it("an adjustment reason may hold an emoji but not half of one, which Postgres cannot store (SEC-80)", () => {
  const parse = (reason: string) => PayAdjustmentInput.safeParse({ amountMinor: 100, reason }).success;
  expect([parse("Great work \u{1F44F}"), parse("Great work \ud83d"), parse("\udc4f Great work")]).toEqual([true, false, false]);
});
