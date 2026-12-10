import { describe, expect, it } from "vitest";
import { decideRefresh, deriveFingerprintKey, generateRefreshToken, hashRefreshToken, refreshExpiry, sessionEnd } from "../../src/auth/refresh-token.js";

const SECRET = "refresh-test-secret-Qw3Er5Ty7Ui9Op1As";
const now = new Date("2026-12-07T09:00:00.000Z");
const future = new Date("2026-12-14T09:00:00.000Z");

describe("refresh token generation and hashing", () => {
  it("makes unguessable url-safe tokens, never the same twice", () => {
    const a = generateRefreshToken();
    const b = generateRefreshToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  it("hashes to 64 hex characters, deterministically, and depends on the secret", () => {
    const t = generateRefreshToken();
    const h = hashRefreshToken(SECRET, t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRefreshToken(SECRET, t)).toBe(h);
    expect(hashRefreshToken(`${SECRET}x`, t)).not.toBe(h);
    expect(hashRefreshToken(SECRET, `${t}x`)).not.toBe(h);
    expect(h).not.toContain(t);
  });

  it("derives a fingerprint key that is not the token hash key", () => {
    expect(deriveFingerprintKey(SECRET).length).toBe(32);
    expect(deriveFingerprintKey(SECRET).toString("hex")).not.toBe(hashRefreshToken(SECRET, ""));
    expect(deriveFingerprintKey(SECRET).equals(deriveFingerprintKey(SECRET))).toBe(true);
  });
});

describe("decideRefresh (rotation policy)", () => {
  it("rotates a live, unused token", () => {
    expect(decideRefresh({ expiresAt: future, revokedAt: null, replacedById: null }, now)).toEqual({ action: "rotate" });
  });
  it("rejects an unknown token", () => {
    expect(decideRefresh(null, now)).toEqual({ action: "reject" });
  });
  it("rejects an expired token, including one expiring exactly now", () => {
    expect(decideRefresh({ expiresAt: new Date(now.getTime() - 1), revokedAt: null, replacedById: null }, now)).toEqual({ action: "reject" });
    expect(decideRefresh({ expiresAt: now, revokedAt: null, replacedById: null }, now)).toEqual({ action: "reject" });
  });
  it("treats a rotated token coming back as reuse (theft signal)", () => {
    expect(decideRefresh({ expiresAt: future, revokedAt: now, replacedById: "next" }, now)).toEqual({ action: "reuse" });
  });
  it("only rejects a logged-out (revoked, never rotated) token: a stale client must not close the other sessions", () => {
    expect(decideRefresh({ expiresAt: future, revokedAt: now, replacedById: null }, now)).toEqual({ action: "reject" });
  });
  it("reuse wins over expiry: an old stolen token is still a signal", () => {
    expect(decideRefresh({ expiresAt: new Date(0), revokedAt: now, replacedById: "n" }, now)).toEqual({ action: "reuse" });
  });
});

describe("refreshExpiry", () => {
  it("adds whole days in UTC", () => {
    expect(refreshExpiry(now, 7).toISOString()).toBe("2026-12-14T09:00:00.000Z");
    expect(refreshExpiry(now, 1).toISOString()).toBe("2026-12-08T09:00:00.000Z");
  });
});

describe("SEC-23: absolute session lifetime", () => {
  const login = new Date("2026-01-01T00:00:00Z");
  it("caps each new refresh token at the end of the login", () => {
    const end = sessionEnd(login, 30);
    expect(end.toISOString()).toBe("2026-01-31T00:00:00.000Z");
    expect(refreshExpiry(new Date("2026-01-30T00:00:00Z"), 7, end)).toEqual(end);
    expect(refreshExpiry(new Date("2026-01-02T00:00:00Z"), 7, end).toISOString()).toBe("2026-01-09T00:00:00.000Z");
  });
});
