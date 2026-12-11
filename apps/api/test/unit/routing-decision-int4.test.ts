import { describe, expect, it } from "vitest";
import { insertDecision, type DecisionRow } from "../../src/routing/lead-writes.js";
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

  // BUG (backend): a lead that waited longer than 24.8 days (the seeded demo leads are 193 days old) overflows the
  // INT4 column, Prisma throws, and the sweep can never route it ("failed" forever).
  // Remove `.fails` when insertDecision clamps. handoffs/2026-12-12-qa-to-backend-real-api.md
  it.fails("never writes a value an INT4 column cannot hold", async () => {
    const stored = await storedDecidedInMs(193 * 24 * 3_600_000);
    expect(stored).toBeLessThanOrEqual(INT4_MAX);
  });
});
