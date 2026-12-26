import { describe, expect, it } from "vitest";
import { approveFrom, basisSentence, momentFor, periodHasEnded, periodLabel, rateExplained, rateHeadline, recentPeriods, ruleState, warningSentence, workedExample } from "./pay-words";

describe("pay words", () => {
  it("walks back through half months across a year end", () => {
    expect(recentPeriods(3, "2027-01-02").map((p) => periodLabel(p.periodStart, p.periodEnd))).toEqual(["January 1–15, 2027", "December 16–31, 2026", "December 1–15, 2026"]);
  });
  it("opens approval the day after the period ends", () => {
    expect(periodHasEnded("2026-12-15", "2026-12-15")).toBe(false);
    expect(periodHasEnded("2026-12-15", "2026-12-16")).toBe(true);
    expect(approveFrom("2026-11-30")).toContain("December 1, 2026");
  });
  it("starts a rule now when the date is today, and at local midnight otherwise", () => {
    const now = Date.parse("2026-12-26T03:00:00Z");
    expect(momentFor("2026-12-26", now)).toBe("2026-12-26T03:00:00.000Z");
    expect(momentFor("2027-01-01", now)).toBe("2026-12-31T16:00:00.000Z");
  });
  it("says what a rule pays using the shared sum", () => {
    const tiers = { kind: "TIERED" as const, tiers: [{ fromMinor: 0, toMinor: 500_000, rateBps: 200 }, { fromMinor: 500_000, toMinor: null, rateBps: 350 }] };
    expect(rateHeadline(tiers)).toBe("2% to 3.5%");
    expect(rateExplained(tiers)).toContain("then 3.5% on anything above");
    expect(workedExample(tiers, 1_000_000)).toContain("275.00");
  });
  it("knows whether a rule is in force", () => {
    const now = Date.parse("2026-12-26T00:00:00Z");
    expect(ruleState({ effectiveFrom: "2027-01-01T00:00:00Z", effectiveTo: null }, now)).toBe("upcoming");
    expect(ruleState({ effectiveFrom: "2026-01-01T00:00:00Z", effectiveTo: "2026-12-01T00:00:00Z" }, now)).toBe("ended");
  });
  it("puts warnings and sums in plain words", () => {
    expect(warningSentence({ kind: "PAYOUT_AMOUNT_MISSING", jobReference: "JB-1" }, "Silangan Crew")).toContain("no agreed amount for JB-1");
    expect(basisSentence({ basis: { ruleId: "r", baseMinor: 500_000, jobCommissionMinor: 50_000, shareMinor: 25_000, sharedBy: 2 } })).toContain("split 2 ways");
    expect(basisSentence({ basis: null })).toBeNull();
  });
});
