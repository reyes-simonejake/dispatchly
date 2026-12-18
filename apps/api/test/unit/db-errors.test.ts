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
      logAsError: true, // a money CHECK refused an API-computed value: an API bug, logged
    });
    expect(mapDatabaseError(unknown(checkMsg("leads_owner_and_due")))).not.toHaveProperty("logAsError");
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

describe("Phase 2 database function errors", () => {
  const pg = (code: string, message: string) => known("P2010", { code, message }, `Raw query failed. Code: \`${code}\`. Message: \`ERROR: ${message}\``);

  it.each([
    ["phone number is not valid", "invalid_phone"],
    ["email is not valid", "invalid_email"],
    ["name must be 1 to 120 characters", "invalid_name"],
    ["message is too long", "message_too_long"],
    ["attribution value is too long", "invalid_request"],
    ["fingerprint must be a 64-character hex string", "invalid_request"],
  ])("maps check_violation %j to 422 %s", (message, code) => {
    expect(mapDatabaseError(pg("23514", message))).toMatchObject({ status: 422, code });
  });

  it("maps an immutable first touch to 409 and keeps the lead attribution rule", () => {
    expect(mapDatabaseError(pg("23514", "first-touch attribution is immutable"))).toMatchObject({ status: 409, code: "first_touch_immutable" });
    expect(mapDatabaseError(pg("23514", "lead attribution is immutable (lead 1)"))).toMatchObject({ status: 409, code: "lead_attribution_immutable" });
  });

  it("maps 22023 by message", () => {
    expect(mapDatabaseError(pg("22023", "unknown city or service"))).toMatchObject({ status: 422, code: "unknown_city_or_service" });
    expect(mapDatabaseError(pg("22023", "pick two different customers"))).toMatchObject({ status: 422, code: "same_customer" });
    expect(mapDatabaseError(pg("22023", "both customers must be live"))).toMatchObject({ status: 422, code: "customer_not_live" });
    expect(mapDatabaseError(pg("22023", "something else"))).toMatchObject({ status: 422, code: "invalid_request" });
  });

  it("maps P0002 to 404 and P0429 to 429, without leaking the database message", () => {
    expect(mapDatabaseError(pg("P0002", "unknown widget key"))).toMatchObject({ status: 404, code: "not_found" });
    const tooMany = mapDatabaseError(pg("P0429", "too many submissions"));
    expect(tooMany).toMatchObject({ status: 429, code: "too_many_requests" });
    expect(JSON.stringify(tooMany)).not.toContain("widget");
  });
});

describe("quote discount reason and address (20261216000100)", () => {
  const trigger = (msg: string) => known("P2010", { code: "23514", message: msg }, `Raw query failed. Code: \`23514\`. Message: \`${msg}\``);
  it("a bad reason shape and a missing reason are 422 with plain codes", () => {
    expect(mapDatabaseError(unknown(checkMsg("quotes_discount_reason_shape")))).toMatchObject({ status: 422, code: "discount_reason_invalid" });
    expect(mapDatabaseError(unknown(checkMsg("quotes_discount_reason_required")))).toMatchObject({ status: 422, code: "discount_reason_required" });
  });
  it("another customer's or a deleted address is the same 422 address_not_found", () => {
    for (const msg of ["quote 0f-1 address belongs to another customer", "quote 0f-1 cannot use a deleted address"]) {
      expect(mapDatabaseError(trigger(msg))).toMatchObject({ status: 422, code: "address_not_found" });
    }
  });
  it("the address foreign key (other company, other city, unknown id) is 422 address_not_found; any other FK stays generic", () => {
    expect(mapDatabaseError(known("P2003", { constraint: "quotes_addressId_companyId_cityId_fkey" }))).toMatchObject({ status: 422, code: "address_not_found" });
    expect(mapDatabaseError(known("P2003", undefined, "Foreign key constraint violated on the constraint: `quotes_addressId_companyId_cityId_fkey`"))).toMatchObject({ code: "address_not_found" });
    expect(mapDatabaseError(known("P2003", { constraint: "jobs_bookingId_fkey" }))).toMatchObject({ status: 422, code: "foreign_key_violation" });
  });
  it("editing a frozen quote is 409 quote_frozen; deleting an address in use is 409 still_in_use", () => {
    expect(mapDatabaseError(trigger("quote 0f-1 is no longer a draft: its price, discount reason, address, city and token are frozen"))).toMatchObject({ status: 409, code: "quote_frozen" });
    expect(mapDatabaseError(known("P2010", { code: "23001" }))).toMatchObject({ status: 409, code: "still_in_use" });
    // Prisma reports the RESTRICT on deleting the parent as P2003 with the parent's model name
    expect(mapDatabaseError(known("P2003", { modelName: "Address", constraint: "quotes_addressId_companyId_cityId_fkey" }))).toMatchObject({ status: 409, code: "still_in_use" });
    expect(mapDatabaseError(known("P2003", { modelName: "Quote", constraint: "quotes_addressId_companyId_cityId_fkey" }))).toMatchObject({ status: 422, code: "address_not_found" });
    expect(mapDatabaseError(Object.assign(new Error("update or delete on table \"addresses\" violates RESTRICT setting"), { code: "23001" }))?.detail).not.toMatch(/addresses/);
  });
});
