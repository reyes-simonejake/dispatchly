import { describe, expect, it } from "vitest";
import { extractSqlState, mapDatabaseError } from "../../src/common/db-errors.js";

/** Shapes Prisma 6 produces (duck-typed; no DB needed). */
const known = (code: string, meta?: Record<string, unknown>, message = "") =>
  Object.assign(new Error(message), { name: "PrismaClientKnownRequestError", code, meta });
const unknown = (message: string) => Object.assign(new Error(message), { name: "PrismaClientUnknownRequestError" });

const checkMsg = (constraint: string) =>
  `ConnectorError(QueryError(PostgresError { code: "23514", message: "new row for relation \\"invoices\\" violates check constraint \\"${constraint}\\"", severity: "ERROR", detail: Some("Failing row contains (Juan Example, 0917...)") }))`;

describe("extractSqlState", () => {
  it("reads raw-query meta, Prisma codes, pg codes and unknown-error text", () => {
    expect(extractSqlState(known("P2010", { code: "23514" }))).toBe("23514");
    expect(extractSqlState(known("P2002", { target: ["number"] }))).toBe("23505");
    expect(extractSqlState(known("P2003"))).toBe("23503");
    expect(extractSqlState(Object.assign(new Error("x"), { code: "42501" }))).toBe("42501");
    expect(extractSqlState(unknown(checkMsg("invoices_total_matches")))).toBe("23514");
    expect(extractSqlState(new Error("boom"))).toBeUndefined();
    expect(extractSqlState("not an error")).toBeUndefined();
  });
});

describe("mapDatabaseError: SQLSTATE 23514 check_violation", () => {
  it("maps a declarative CHECK to 422 with the constraint as code", () => {
    expect(mapDatabaseError(unknown(checkMsg("invoices_total_matches")))).toEqual({
      status: 422,
      title: "Unprocessable Content",
      detail: "The values break a business rule.",
      code: "invoices_total_matches",
    });
    expect(mapDatabaseError(unknown(checkMsg("leads_owner_and_due")))?.code).toBe("leads_owner_and_due");
  });

  it.each([
    ['job 1 cannot be DONE with an incomplete checklist', "job_checklist_incomplete"],
    ["job 1 cannot be PAID without a successful payment", "job_payment_missing"],
    ["lead attribution is immutable (lead 1)", "lead_attribution_immutable"],
    ["some other trigger rule", "state_conflict"],
  ])("maps the trigger %j to 409 %s", (triggerMsg, code) => {
    const err = known("P2010", { code: "23514", message: triggerMsg }, `Raw query failed. Code: \`23514\`. Message: \`${triggerMsg}\``);
    expect(mapDatabaseError(err)).toMatchObject({ status: 409, title: "Conflict", code });
  });

  it("also reads unescaped pg driver messages", () => {
    const pg = Object.assign(new Error('new row for relation "quotes" violates check constraint "quotes_total_matches"'), { code: "23514" });
    expect(mapDatabaseError(pg)).toMatchObject({ status: 422, code: "quotes_total_matches" });
  });

  it("never copies database text (row values) into the detail", () => {
    const mapped = mapDatabaseError(unknown(checkMsg("invoices_total_matches")));
    expect(mapped?.detail).not.toMatch(/Juan|Failing row/);
  });
});

describe("mapDatabaseError: other states", () => {
  it.each([
    [known("P2002"), 409, "unique_violation"],
    [known("P2003"), 422, "foreign_key_violation"],
    [known("P2025"), 404, "not_found"],
    [known("P2028"), 503, "db_unavailable"],
    [known("P2010", { code: "42501" }), 403, "forbidden"],
    [known("P2010", { code: "40001" }), 503, "retry"],
    [known("P2010", { code: "57014" }), 503, "timeout"],
  ])("%#", (err, status, code) => {
    expect(mapDatabaseError(err)).toMatchObject({ status, code });
  });

  it("returns null for unrecognised errors (→ 500)", () => {
    expect(mapDatabaseError(new Error("boom"))).toBeNull();
    expect(mapDatabaseError(known("P2010", { code: "XX000" }))).toBeNull();
    expect(mapDatabaseError(null)).toBeNull();
  });
});
