import { describe, expect, it } from "vitest";
import type { Principal } from "../../src/auth/principal.js";
import { type CurrentUserState, principalStaleReason } from "../../src/auth/principal-validator.js";
import { AccessTokenService } from "../../src/auth/access-token.service.js";
import { loadConfig } from "../../src/config/env.js";

const CITY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CITY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const principal: Principal = {
  userId: "22222222-2222-4222-8222-222222222222",
  companyId: "11111111-1111-4111-8111-111111111111",
  role: "CITY_MANAGER",
  cityIds: [CITY_A],
};
const issuedAt = new Date("2026-12-07T09:00:00.000Z");
const current: CurrentUserState = { role: "CITY_MANAGER", active: true, cityIds: [CITY_A] };

describe("principalStaleReason (SEC-10)", () => {
  it("accepts a token that matches the user", () => {
    expect(principalStaleReason(principal, issuedAt, current)).toBeNull();
  });

  it("accepts a token with fewer cities than the user has now", () => {
    expect(principalStaleReason(principal, issuedAt, { ...current, cityIds: [CITY_B, CITY_A.toUpperCase()] })).toBeNull();
  });

  it("names each kind of staleness", () => {
    expect(principalStaleReason(principal, issuedAt, null)).toBe("user_missing");
    expect(principalStaleReason(principal, issuedAt, { ...current, active: false })).toBe("user_inactive");
    expect(principalStaleReason(principal, issuedAt, { ...current, role: "ADMIN" })).toBe("role_changed");
    expect(principalStaleReason(principal, issuedAt, { ...current, cityIds: [CITY_B] })).toBe("city_removed");
  });

  it("revokes tokens issued before sessionsValidAfter (Phase 2 seam)", () => {
    const later = new Date(issuedAt.getTime() + 1000);
    expect(principalStaleReason(principal, issuedAt, { ...current, sessionsValidAfter: later })).toBe("session_revoked");
    expect(principalStaleReason(principal, later, { ...current, sessionsValidAfter: issuedAt })).toBeNull();
    expect(principalStaleReason(principal, issuedAt, { ...current, sessionsValidAfter: null })).toBeNull();
  });
});

describe("access token lifetime (SEC-10)", () => {
  const env = { NODE_ENV: "test", DATABASE_URL: "postgresql://x@localhost/x", JWT_ACCESS_SECRET: "unit-test-secret-0123456789abcdef", JWT_REFRESH_SECRET: "unit-test-refresh-0123456789abcdefgh", REDIS_URL: "redis://localhost:6379" };

  it("defaults to 10 minutes and cannot exceed 15", () => {
    expect(loadConfig(env).JWT_ACCESS_TTL_SECONDS).toBe(600);
    expect(loadConfig({ ...env, JWT_ACCESS_TTL_SECONDS: "900" }).JWT_ACCESS_TTL_SECONDS).toBe(900);
    expect(() => loadConfig({ ...env, JWT_ACCESS_TTL_SECONDS: "901" })).toThrow(/JWT_ACCESS_TTL_SECONDS/);
  });

  it("verify() returns when the token was issued", async () => {
    const svc = new AccessTokenService(loadConfig(env));
    const { token } = await svc.sign(principal, new Date());
    const before = Date.now();
    const v = await svc.verify(token);
    expect(Math.abs(v.issuedAt.getTime() - before)).toBeLessThan(2000);
    // issuedAt keeps milliseconds (SEC-23); `exp` is counted from the whole second.
    expect(v.expiresAt.getTime() - v.issuedAt.getTime()).toBeLessThanOrEqual(600_000);
    expect(v.expiresAt.getTime() - v.issuedAt.getTime()).toBeGreaterThan(599_000);
  });
});
