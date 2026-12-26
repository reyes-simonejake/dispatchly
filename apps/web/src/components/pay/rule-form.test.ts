import { CreateCommissionRuleInput } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { addDays, localDay } from "@/lib/pay-words";
import { ANY, parsePercent, RuleForm, termsFrom, toInput } from "./rule-form";

const form: RuleForm = { serviceId: ANY, role: "STAFF", kind: "PERCENT", rate: "12.5", flat: "", tiers: [], start: localDay() };

describe("new commission rule form", () => {
  it("reads a percentage as basis points without floating point", () => {
    expect(["12.5", "0.29", "100", "10 %", "100.01", "-1", "1,5", ""].map(parsePercent)).toEqual([1250, 29, 10_000, 1000, null, null, null, null]);
  });

  it("builds steps that start at zero and follow on, and refuses steps out of order", () => {
    const tiers = [{ upTo: "5,000", rate: "2" }, { upTo: "", rate: "3.5" }];
    expect(termsFrom({ ...form, kind: "TIERED", tiers })).toEqual({
      kind: "TIERED",
      tiers: [{ fromMinor: 0, toMinor: 500_000, rateBps: 200 }, { fromMinor: 500_000, toMinor: null, rateBps: 350 }],
    });
    const back = [{ upTo: "5000", rate: "2" }, { upTo: "4000", rate: "3" }, { upTo: "", rate: "4" }];
    expect(RuleForm.safeParse({ ...form, kind: "TIERED", tiers: back }).success).toBe(false);
  });

  it("refuses a start in the past and sends what the contract accepts", () => {
    expect(RuleForm.safeParse({ ...form, start: addDays(localDay(), -1) }).success).toBe(false);
    expect(CreateCommissionRuleInput.safeParse(toInput(form)).success).toBe(true);
  });
});
