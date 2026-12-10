import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptTotpSecret, encryptTotpSecret, isTotpSecret, matchTotpStep, totpCode, totpStep } from "../../src/auth/totp.js";
import { loadConfig, weakTotpKeyReason } from "../../src/config/env.js";

/** RFC 6238 appendix B, SHA-1 seed "12345678901234567890" as base32; the 6-digit code is the last 6 of the 8. */
const RFC = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const KEY = randomBytes(32).toString("base64");
const USER = "0f000000-0000-4000-8000-000000000001";

describe("TOTP codes", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("matches the RFC 6238 vector at t=%i", (seconds, code) => {
    expect(totpCode(RFC, totpStep(new Date(seconds * 1000)))).toBe(code);
  });

  it("accepts one step either side, returns which step matched, and refuses the rest", () => {
    const now = new Date(1_700_000_010_000);
    const step = totpStep(now);
    for (const d of [-1, 0, 1]) expect(matchTotpStep(RFC, totpCode(RFC, step + d), now)).toBe(step + d);
    for (const d of [-3, -2, 2, 3]) expect(matchTotpStep(RFC, totpCode(RFC, step + d), now)).toBeNull();
    expect(matchTotpStep(RFC, "12345", now)).toBeNull();
  });
});

describe("TOTP secret at rest", () => {
  it("round-trips in the v1 envelope with a fresh IV each time, and never contains the secret", () => {
    const a = encryptTotpSecret(RFC, USER, KEY);
    expect(a).toMatch(/^v1:[\w-]{16}:[\w-]{22}:[\w-]+$/);
    expect(a).not.toContain(RFC);
    expect(encryptTotpSecret(RFC, USER, KEY)).not.toBe(a);
    expect(decryptTotpSecret(a, USER, KEY)).toBe(RFC);
  });

  it("fails closed: other key, other user, tampered, or not the envelope", () => {
    const a = encryptTotpSecret(RFC, USER, KEY);
    const parts = a.split(":");
    const flipped = [...parts.slice(0, 3), (parts[3]![0] === "A" ? "B" : "A") + parts[3]!.slice(1)].join(":");
    expect(decryptTotpSecret(a, USER, randomBytes(32).toString("base64"))).toBeNull();
    expect(decryptTotpSecret(a, "0f000000-0000-4000-8000-000000000002", KEY)).toBeNull();
    expect(decryptTotpSecret(flipped, USER, KEY)).toBeNull();
    expect(decryptTotpSecret(`${parts[0]}:${parts[1]}:AAAA:${parts[3]}`, USER, KEY)).toBeNull();
    for (const junk of ["enc:v1:xxxx", RFC, "", "v2:a:b:c"]) expect(decryptTotpSecret(junk, USER, KEY)).toBeNull();
  });

  it("only encrypts a well-formed secret", () => {
    for (const bad of ["short", RFC.toLowerCase(), `${RFC}====`, "0189".repeat(8)]) {
      expect(isTotpSecret(bad)).toBe(false);
      expect(() => encryptTotpSecret(bad, USER, KEY)).toThrow(/base32/);
    }
  });
});

describe("TOTP_ENCRYPTION_KEY rule", () => {
  const base = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://x@localhost/x",
    JWT_ACCESS_SECRET: "unit-test-secret-0123456789abcdef",
    JWT_REFRESH_SECRET: "unit-test-refresh-0123456789abcdefgh",
    REDIS_URL: "redis://localhost:6379",
  };

  it("is optional, and accepts 32 random bytes in base64", () => {
    expect(loadConfig(base).TOTP_ENCRYPTION_KEY).toBeUndefined();
    expect(loadConfig({ ...base, TOTP_ENCRYPTION_KEY: KEY }).TOTP_ENCRYPTION_KEY).toBe(KEY);
  });

  it.each([
    ["too short", randomBytes(16).toString("base64")],
    ["too long", randomBytes(48).toString("base64")],
    ["not base64", "x".repeat(44)],
    ["all zero", Buffer.alloc(32).toString("base64")],
    ["repetitive", Buffer.alloc(32, "ab").toString("base64")],
  ])("refuses a key that is %s, without echoing it", (_name, key) => {
    expect(weakTotpKeyReason(key)).not.toBeNull();
    expect(() => loadConfig({ ...base, TOTP_ENCRYPTION_KEY: key })).toThrow(/TOTP_ENCRYPTION_KEY/);
    try {
      loadConfig({ ...base, TOTP_ENCRYPTION_KEY: key });
    } catch (err) {
      expect(String(err)).not.toContain(key);
    }
  });
});
