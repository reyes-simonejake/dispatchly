import { describe, expect, it } from "vitest";
import { describeFailure } from "../../src/routing/lead-jobs.processor.js";
import { clampDecidedInMs, INT4_MAX as CAP, insertDecision, type DecisionRow } from "../../src/routing/lead-writes.js";
import type { Tx } from "../../src/db/db-context.service.js";

/** `lead_routing_decisions.decidedInMs` is a Postgres INT4. */
const INT4_MAX = 2_147_483_647;

const row = (decidedInMs: number): DecisionRow => ({
  companyId: "c", cityId: "city", leadId: "lead", assigneeId: null, kind: "ESCALATED", rule: "r", ruleVersion: 1,
  explanation: "x", candidates: [], previousAssigneeId: null, decidedInMs,
});

async function storedDecidedInMs(decidedInMs: number): Promise<number | null> {
  let stored: number | null = null;
  const tx = {
    leadRoutingDecision: {
      create: async ({ data }: { data: { decidedInMs: number | null } }) => {
        stored = data.decidedInMs;
        return { id: "d" };
      },
    },
  } as unknown as Tx;
  await insertDecision(tx, row(decidedInMs));
  return stored;
}

describe("routing decision time", () => {
  it("keeps a normal decision time as it is", async () => {
    expect(await storedDecidedInMs(1_500)).toBe(1_500);
  });

  // A lead that waited longer than 24.8 days (the seeded demo leads are 193 days old) used to overflow the INT4
  // column, so the sweep could never route it. insertDecision now caps the value.
  it("never writes a value an INT4 column cannot hold", async () => {
    const stored = await storedDecidedInMs(193 * 24 * 3_600_000);
    expect(stored).toBeLessThanOrEqual(INT4_MAX);
  });
});

describe("clampDecidedInMs", () => {
  it("caps at the INT4 maximum and keeps the exact boundary", () => {
    expect(clampDecidedInMs(INT4_MAX)).toBe(INT4_MAX);
    expect(clampDecidedInMs(INT4_MAX + 1)).toBe(INT4_MAX);
    expect(clampDecidedInMs(Number.MAX_SAFE_INTEGER)).toBe(INT4_MAX);
  });
  it("rounds, floors at zero and passes null and non-finite values through as null", () => {
    expect(clampDecidedInMs(1_499.6)).toBe(1_500);
    expect(clampDecidedInMs(-5)).toBe(0);
    expect(clampDecidedInMs(null)).toBeNull();
    expect(clampDecidedInMs(Number.NaN)).toBeNull();
    expect(clampDecidedInMs(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("describeFailure", () => {
  it("names the cause from the last line and never the echoed query", () => {
    const err = new Error("Invalid `create()` invocation:\n\n{ data: { explanation: 'Mia Cruz' } }\n\nUnable to fit integer value '16675200000' into an INT4");
    const text = describeFailure(err);
    expect(text).toContain("Unable to fit integer value");
    expect(text).not.toContain("Mia Cruz");
  });
  it("copes with non-errors", () => expect(describeFailure("x")).toBe("error"));
});
