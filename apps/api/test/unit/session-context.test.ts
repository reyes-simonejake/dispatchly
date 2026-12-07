import { describe, expect, it } from "vitest";
import {
  buildSessionSettings,
  contextFromPrincipal,
  setLocalRoleSql,
  systemContext,
} from "../../src/db/session-context.js";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CITY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CITY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("buildSessionSettings", () => {
  it("renders the four set_config values for a city manager", () => {
    expect(buildSessionSettings({ companyId: COMPANY, userId: USER, role: "CITY_MANAGER", cityIds: [CITY_B, CITY_A, CITY_B] })).toEqual({
      companyId: COMPANY,
      userId: USER,
      role: "CITY_MANAGER",
      cityIds: `${CITY_A},${CITY_B}`, // de-duplicated, sorted
    });
  });

  it("uses '' for no cities", () => {
    expect(buildSessionSettings({ companyId: COMPANY, userId: USER, role: "ADMIN", cityIds: [] }).cityIds).toBe("");
  });

  it("renders SYSTEM with an empty user", () => {
    expect(buildSessionSettings(systemContext(COMPANY))).toEqual({ companyId: COMPANY, userId: "", role: "SYSTEM", cityIds: "" });
  });

  it.each([
    ["non-uuid company", { companyId: "acme", userId: USER, role: "ADMIN", cityIds: [] }],
    ["non-uuid city (comma smuggling)", { companyId: COMPANY, userId: USER, role: "STAFF", cityIds: [`${CITY_A},${CITY_B}`] }],
    ["unknown role", { companyId: COMPANY, userId: USER, role: "SUPERUSER", cityIds: [] }],
    ["user role without a user", { companyId: COMPANY, userId: null, role: "STAFF", cityIds: [] }],
    ["SYSTEM carrying a user", { companyId: COMPANY, userId: USER, role: "SYSTEM", cityIds: [] }],
  ])("rejects %s", (_name, ctx) => {
    expect(() => buildSessionSettings(ctx as never)).toThrow(/Invalid DB session context/);
  });
});

describe("contextFromPrincipal", () => {
  it("copies the verified principal and never yields SYSTEM", () => {
    const ctx = contextFromPrincipal({ userId: USER, companyId: COMPANY, role: "SUBCONTRACTOR", cityIds: [CITY_A] });
    expect(ctx).toEqual({ companyId: COMPANY, userId: USER, role: "SUBCONTRACTOR", cityIds: [CITY_A] });
  });
});

describe("setLocalRoleSql", () => {
  it("quotes an allow-listed role name", () => {
    expect(setLocalRoleSql("dispatchly_app")).toBe('SET LOCAL ROLE "dispatchly_app"');
  });
  it("refuses anything else", () => {
    expect(() => setLocalRoleSql('x"; RESET ROLE; --')).toThrow();
    expect(() => setLocalRoleSql("Dispatchly")).toThrow();
  });
});
