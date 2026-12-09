import { SignJWT, UnsecuredJWT } from "jose";
import { describe, expect, it } from "vitest";
import { AccessTokenService, InvalidTokenError } from "../../src/auth/access-token.service.js";
import { loadConfig } from "../../src/config/env.js";
import type { Principal } from "../../src/auth/principal.js";

const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: "postgresql://x@localhost/x", JWT_ACCESS_SECRET: "unit-test-secret-0123456789abcdef", JWT_REFRESH_SECRET: "unit-test-refresh-0123456789abcdefgh", REDIS_URL: "redis://localhost:6379" });
const svc = new AccessTokenService(config);
const principal: Principal = {
  userId: "22222222-2222-4222-8222-222222222222",
  companyId: "11111111-1111-4111-8111-111111111111",
  role: "CITY_MANAGER",
  cityIds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
};
const key = new TextEncoder().encode(config.JWT_ACCESS_SECRET);

async function forge(claims: Record<string, unknown>, opts: { exp?: number; aud?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(principal.userId)
    .setIssuer(config.JWT_ISSUER)
    .setAudience(opts.aud ?? config.JWT_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(opts.exp ?? now + 60)
    .sign(key);
}

describe("AccessTokenService", () => {
  it("round-trips a principal", async () => {
    const { token, expiresAt } = await svc.sign(principal);
    const verified = await svc.verify(token);
    expect(verified.principal).toEqual(principal);
    expect(verified.expiresAt.getTime()).toBe(expiresAt.getTime());
  });

  it("rejects a token signed with another secret", async () => {
    const other = new AccessTokenService({ ...config, JWT_ACCESS_SECRET: "another-secret-0123456789abcdefgh" });
    const { token } = await other.sign(principal);
    await expect(svc.verify(token)).rejects.toMatchObject({ reason: "invalid" });
  });

  it("reports expiry separately", async () => {
    const { token } = await svc.sign(principal, new Date(Date.now() - 3600_000));
    await expect(svc.verify(token)).rejects.toBeInstanceOf(InvalidTokenError);
    await expect(svc.verify(token)).rejects.toMatchObject({ reason: "expired" });
  });

  it("rejects alg=none, wrong audience and garbage", async () => {
    const unsigned = new UnsecuredJWT({ cid: principal.companyId, role: "ADMIN", cities: [] })
      .setSubject(principal.userId)
      .setIssuer(config.JWT_ISSUER)
      .setAudience(config.JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("1m")
      .encode();
    await expect(svc.verify(unsigned)).rejects.toMatchObject({ reason: "invalid" });
    await expect(svc.verify(await forge({ cid: principal.companyId, role: "ADMIN", cities: [] }, { aud: "someone-else" }))).rejects.toMatchObject({ reason: "invalid" });
    await expect(svc.verify("a.b.c")).rejects.toMatchObject({ reason: "invalid" });
  });

  it("never accepts SYSTEM (or any unknown role) from a token, even a validly signed one", async () => {
    await expect(svc.verify(await forge({ cid: principal.companyId, role: "SYSTEM", cities: [] }))).rejects.toMatchObject({ reason: "invalid" });
  });

  it("rejects malformed company/city claims", async () => {
    await expect(svc.verify(await forge({ cid: "acme", role: "ADMIN", cities: [] }))).rejects.toMatchObject({ reason: "invalid" });
    await expect(svc.verify(await forge({ cid: principal.companyId, role: "STAFF", cities: ["x,y"] }))).rejects.toMatchObject({ reason: "invalid" });
  });
});
