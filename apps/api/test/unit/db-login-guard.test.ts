import { describe, expect, it } from "vitest";
import { dbLoginProblem } from "../../src/db/db-login.guard.js";

const none = { superuser: false, bypassRls: false, ownsTables: false };

describe("dbLoginProblem (SEC-08)", () => {
  it("accepts only a login with none of the three powers", () => {
    expect(dbLoginProblem(none)).toBeNull();
    expect(dbLoginProblem({ ...none, superuser: true })).toMatch(/superuser/);
    expect(dbLoginProblem({ ...none, bypassRls: true })).toMatch(/BYPASSRLS/);
    expect(dbLoginProblem({ ...none, ownsTables: true })).toMatch(/table owner/);
  });
  it("fails closed when the answer is missing", () => {
    expect(dbLoginProblem(undefined)).not.toBeNull();
    expect(dbLoginProblem({} as never)).not.toBeNull();
  });
});
