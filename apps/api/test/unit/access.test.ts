import { describe, expect, it } from "vitest";
import { accessDecision, readCityId } from "../../src/auth/access.guard.js";
import { canAccessCity, type Principal } from "../../src/auth/principal.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const p = (role: Principal["role"], cityIds: string[] = [A]): Principal => ({
  userId: "22222222-2222-4222-8222-222222222222",
  companyId: "11111111-1111-4111-8111-111111111111",
  role,
  cityIds,
});

describe("canAccessCity", () => {
  it("admin sees every city; others only their own", () => {
    expect(canAccessCity(p("ADMIN", []), B)).toBe(true);
    expect(canAccessCity(p("CITY_MANAGER"), A)).toBe(true);
    expect(canAccessCity(p("CITY_MANAGER"), B)).toBe(false);
    expect(canAccessCity(p("SUBCONTRACTOR"), B)).toBe(false);
  });
});

describe("accessDecision", () => {
  it("allows when no rule applies", () => {
    expect(accessDecision(p("STAFF"), undefined, undefined)).toBeNull();
  });
  it("denies a role not in @Roles", () => {
    expect(accessDecision(p("SUBCONTRACTOR"), ["ADMIN", "CITY_MANAGER"], undefined)).toBe("role");
    expect(accessDecision(p("CITY_MANAGER"), ["ADMIN", "CITY_MANAGER"], A)).toBeNull();
  });
  it("denies another city (manager A asking for city B)", () => {
    expect(accessDecision(p("CITY_MANAGER"), undefined, B)).toBe("city");
    expect(accessDecision(p("ADMIN", []), undefined, B)).toBeNull();
  });
});

describe("readCityId", () => {
  const req = { params: { cityId: A }, query: { cityId: B }, body: { cityId: ["x"] } } as never;
  it("reads from the declared source only", () => {
    expect(readCityId(req, { from: "param", key: "cityId" })).toBe(A);
    expect(readCityId(req, { from: "query", key: "cityId" })).toBe(B);
  });
  it("turns a non-string value (array smuggling) into a city nobody but admin passes", () => {
    const smuggled = readCityId(req, { from: "body", key: "cityId" });
    expect(smuggled).toBe("");
    expect(accessDecision(p("CITY_MANAGER"), undefined, smuggled)).toBe("city");
    expect(readCityId(req, { from: "body", key: "other" })).toBeUndefined();
  });
});
