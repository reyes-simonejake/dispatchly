import { describe, expect, it } from "vitest";
import { ageingBucket, collectedMinor, costPerMinor, daysInPeriod, ImportAdSpendInput, InsightQuery, median, periodInstants, previousPeriod, ratio, roas, weekStart } from "./insights.js";

describe("periods are Philippine calendar days", () => {
  it("counts both ends and compares with the same number of days just before", () => {
    expect(daysInPeriod("2026-05-01", "2026-05-01")).toBe(1);
    expect(previousPeriod("2026-05-01", "2026-05-30")).toEqual({ from: "2026-04-01", to: "2026-04-30" });
    expect(previousPeriod("2026-03-01", "2026-03-01")).toEqual({ from: "2026-02-28", to: "2026-02-28" });
  });
  it("starts at midnight in Manila, which is 16:00 UTC the day before", () => {
    expect(periodInstants("2026-05-01", "2026-05-31")).toEqual({ gte: "2026-04-30T16:00:00.000Z", lt: "2026-05-31T16:00:00.000Z" });
  });
  it("weeks start on Monday", () => {
    expect(["2026-05-31", "2026-06-01", "2026-06-07", "1969-12-31"].map(weekStart)).toEqual(["2026-05-25", "2026-06-01", "2026-06-01", "1969-12-29"]);
  });
});

describe("figures that cannot be worked out are null, never 0 or NaN", () => {
  it("ratio, ROAS, cost per result and median", () => {
    expect([ratio(1, 4), ratio(0, 4), ratio(0, 0)]).toEqual([0.25, 0, null]);
    expect([roas(300, 100), roas(0, 100), roas(300, 0), roas(300, null)]).toEqual([3, 0, null, null]);
    expect([costPerMinor(1000, 3), costPerMinor(1000, 0), costPerMinor(null, 3)]).toEqual([333, null, null]);
    expect([median([]), median([9]), median([10, 2, 3]), median([1, 2, 3, 10])]).toEqual([null, 9, 3, 2.5]);
  });
});

describe("collected money", () => {
  it("is the paid share of the value, capped, and 0 without an invoice", () => {
    expect(collectedMinor(100_000, { totalMinor: 112_000, paidMinor: 112_000 })).toBe(100_000);
    expect(collectedMinor(100_000, { totalMinor: 112_000, paidMinor: 56_000 })).toBe(50_000);
    expect(collectedMinor(100_000, { totalMinor: 112_000, paidMinor: 200_000 })).toBe(100_000);
    expect(collectedMinor(100_000, null)).toBe(0);
    expect(collectedMinor(0, { totalMinor: 0, paidMinor: 0 })).toBe(0);
  });
});

it("ageing: due today is not late; the edges are 30 and 60 days", () => {
  const due = (d: string | null) => ageingBucket(d, "2026-06-30");
  expect([due(null), due("2026-07-01"), due("2026-06-30"), due("2026-06-29"), due("2026-05-31"), due("2026-05-30"), due("2026-05-01"), due("2026-04-30")]).toEqual(["NOT_DUE", "NOT_DUE", "NOT_DUE", "D1_30", "D1_30", "D31_60", "D31_60", "D61_PLUS"]);
});

it("a query needs real dates, in order, at most 366 days", () => {
  const ok = (from: string, to: string) => InsightQuery.safeParse({ from, to }).success;
  expect([ok("2026-01-01", "2026-12-31"), ok("2024-01-01", "2024-12-31"), ok("2026-01-02", "2026-01-01"), ok("2025-01-01", "2026-01-02"), ok("2026-02-30", "2026-03-01"), ok("0001-01-01", "0001-01-02")]).toEqual([true, true, false, false, false, false]);
});

it("an import refuses the same campaign and day twice, and unknown fields", () => {
  const row = { campaign: "google-brand", day: "2026-05-01", amountMinor: 50_000 };
  expect(ImportAdSpendInput.parse({ rows: [row, { ...row, day: "2026-05-02" }] }).rows[0]).toEqual({ ...row, impressions: 0, clicks: 0 });
  expect(ImportAdSpendInput.safeParse({ rows: [row, { ...row, campaign: " google-brand " }] }).success).toBe(false);
  expect(ImportAdSpendInput.safeParse({ rows: [{ ...row, cityId: "x" }] }).success).toBe(false);
});
