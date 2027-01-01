import { Phase4cProblemCode } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { mapDatabaseError } from "../../src/common/db-errors.js";
import { toProblem } from "../../src/common/problem-details.js";
import { canActOnStatement } from "../../src/payroll/pay-mapper.js";

const RUN = "0f000000-0000-4000-8000-000000000001";
const raw = (code: string, text: string) => Object.assign(new Error(`Raw query failed. Code: \`${code}\`. Message: \`${text}\``), { name: "PrismaClientKnownRequestError", code: "P2010", meta: { code, message: text } });
/** A trigger refusing a model write (commission rules): Prisma knows no P-code for it. */
const write = (code: string, text: string) => Object.assign(new Error(`ConnectorError(QueryError(PostgresError { code: "${code}", message: "${text}", severity: "ERROR" }))`), { name: "PrismaClientUnknownRequestError" });

describe("Phase 4c database refusals", () => {
  const cases: Array<[string, string, number, Phase4cProblemCode]> = [
    ["PC001", "commission_rule_backdated: a rule cannot start or end in the past", 422, "commission_rule_backdated"],
    ["PC002", "commission_rule_overlap: another rule for the same service and role is in force in that time", 409, "commission_rule_overlap"],
    ["PC003", "commission_rule_locked: the rule has already ended", 409, "commission_rule_locked"],
    ["PC004", `pay_run_draft_exists: ${RUN}`, 409, "pay_run_draft_exists"],
    ["PC005", "pay_period_invalid: the period has not ended", 422, "pay_period_invalid"],
    ["PC006", "pay_run_changed: net is now 4200", 409, "pay_run_changed"],
    ["PC007", "pay_statement_invalid_transition: it is already approved", 409, "pay_statement_invalid_transition"],
    ["PC008", "pay_statement_own: nobody acts on their own statement", 403, "pay_statement_own"],
    ["PC009", "payout_amount_missing: 2 job(s) have no agreed amount", 409, "payout_amount_missing"],
    ["PC010", "payout_locked: the amount is on an approved statement; add an adjustment instead", 409, "payout_locked"],
  ];
  it.each(cases)("%s (%s) -> %i %s, from a function and from a model write", (state, text, status, code) => {
    for (const err of [raw(state, text), write(state, text)]) expect(mapDatabaseError(err)).toMatchObject({ status, code });
  });
  it("covers every code of the contract", () => {
    expect(cases.map((c) => c[3]).sort()).toEqual([...Phase4cProblemCode.options].sort());
  });
  it("only the draft's id leaves the message; the new net never does", () => {
    expect(toProblem(raw("PC004", `pay_run_draft_exists: ${RUN}`)).problem).toMatchObject({ code: "pay_run_draft_exists", payRunId: RUN });
    expect(JSON.stringify(toProblem(raw("PC006", "pay_run_changed: net is now 4200")).problem)).not.toContain("4200");
  });
  it("an adjustment or payout the database refuses is a 422 that says so; tiers too", () => {
    for (const text of ["invalid adjustment amount", "invalid payout amount", "invalid statement total: it exceeds the maximum amount"]) {
      expect(mapDatabaseError(raw("22023", text))).toMatchObject({ status: 422, code: "invalid_request", detail: expect.stringContaining("amount") });
    }
    expect(mapDatabaseError(raw("22023", "idempotency key reused"))).toMatchObject({ status: 422, code: "idempotency_key_reused" });
    expect(mapDatabaseError(write("23514", "invalid commission tiers: they start at 0"))).toMatchObject({ status: 422, code: "invalid_request" });
  });
});

describe("canActOnStatement", () => {
  const admin = { userId: "a", role: "ADMIN" } as const, manager = { userId: "m", role: "CITY_MANAGER" } as const;
  const staff = { name: "S", role: "STAFF" }, boss = { name: "B", role: "CITY_MANAGER" };
  it("never the person's own, whatever their role", () => {
    expect(canActOnStatement(admin, { userId: "a", role: "STAFF" }, staff)).toBe(false);
    expect(canActOnStatement(manager, { userId: "m", role: "CITY_MANAGER" }, boss)).toBe(false);
  });
  it("a manager acts on crew, never on someone who is or was a manager; an admin acts on both", () => {
    expect(canActOnStatement(manager, { userId: "s", role: "STAFF" }, staff)).toBe(true);
    expect(canActOnStatement(manager, { userId: "s", role: "SUBCONTRACTOR" }, undefined)).toBe(true);
    expect(canActOnStatement(manager, { userId: "b", role: "CITY_MANAGER" }, staff)).toBe(false);
    expect(canActOnStatement(manager, { userId: "b", role: "STAFF" }, boss)).toBe(false);
    expect(canActOnStatement(admin, { userId: "b", role: "CITY_MANAGER" }, boss)).toBe(true);
  });
});
