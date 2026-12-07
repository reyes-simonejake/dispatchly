import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig, parseTrustProxy, weakSecretReason } from "../../src/config/env.js";

const SECRET = "local-dev-secret-0123456789abcdefXYZ";
const base = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://app:pw@localhost:5432/dispatchly",
  JWT_ACCESS_SECRET: SECRET,
};

describe("loadConfig", () => {
  it("applies defaults", () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ NODE_ENV: "development", PORT: 3000, DB_APP_ROLE: "dispatchly_app", OPENAPI_ENABLED: true, CORS_ORIGINS: [] });
  });

  it("parses CORS origins and coerces numbers", () => {
    const c = loadConfig({ ...base, PORT: "8080", CORS_ORIGINS: "http://localhost:5173, https://demo.example.test" });
    expect(c.PORT).toBe(8080);
    expect(c.CORS_ORIGINS).toEqual(["http://localhost:5173", "https://demo.example.test"]);
  });

  it("treats an empty value as unset", () => {
    expect(loadConfig({ ...base, OPENAPI_ENABLED: "" }).OPENAPI_ENABLED).toBe(true);
    expect(() => loadConfig({ ...base, NODE_ENV: "" })).toThrow(/NODE_ENV/);
    expect(() => loadConfig({ ...base, JWT_ACCESS_SECRET: "" })).toThrow(/JWT_ACCESS_SECRET: is required/);
  });

  it("rejects a non-postgres URL and an injectable role name", () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: "mysql://x" })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, DB_APP_ROLE: 'app"; DROP TABLE leads; --' })).toThrow(/DB_APP_ROLE/);
  });

  it("never echoes secret values in the error", () => {
    const secretUrl = "mysql://user:s3cr3t-pass@db.internal/x";
    try {
      loadConfig({ NODE_ENV: "production", DATABASE_URL: secretUrl, JWT_ACCESS_SECRET: "tiny-key" });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain("s3cr3t-pass");
      expect(String(err)).not.toContain("tiny-key");
      expect(String(err)).toMatch(/DATABASE_URL/);
    }
  });
});

/** SEC-06: the secure behaviour is the default. Each unsafe combination must refuse to load. */
describe("loadConfig fails closed (SEC-06)", () => {
  const { NODE_ENV: _omit, ...noNodeEnv } = base;

  it("refuses to boot when NODE_ENV is missing, even with a strong secret", () => {
    expect(() => loadConfig(noNodeEnv)).toThrow(/NODE_ENV: must be set to development, test or production/);
  });

  it("refuses an unknown NODE_ENV (no silent fallback to development)", () => {
    for (const env of ["prod", "staging", "Production", "dev"]) {
      expect(() => loadConfig({ ...base, NODE_ENV: env }), env).toThrow(/NODE_ENV/);
    }
  });

  it("refuses the published placeholder with NODE_ENV unset (the attack in the review)", () => {
    expect(() => loadConfig({ ...noNodeEnv, JWT_ACCESS_SECRET: "change-me" })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it.each(["development", "test", "production"])("refuses placeholder, short and low-variety secrets with NODE_ENV=%s", (NODE_ENV) => {
    const cases = [
      "change-me",
      "change-me-too",
      "secret",
      "local-dev-secret-0123456789", // 27 chars: the old dev example
      "change-me-change-me-change-me-change-me", // long, but a placeholder
      "CHANGEME0123456789abcdefghijklmnopq", // placeholder in another case
      "x".repeat(40),
      "abababababababababababababababab12",
    ];
    for (const JWT_ACCESS_SECRET of cases) {
      expect(() => loadConfig({ ...base, NODE_ENV, JWT_ACCESS_SECRET }), JWT_ACCESS_SECRET).toThrow(/JWT_ACCESS_SECRET/);
    }
  });

  it("serves /docs by default only in development", () => {
    const strong = { ...base, JWT_ACCESS_SECRET: randomBytes(24).toString("hex") };
    expect(loadConfig({ ...strong, NODE_ENV: "development" }).OPENAPI_ENABLED).toBe(true);
    expect(loadConfig({ ...strong, NODE_ENV: "test" }).OPENAPI_ENABLED).toBe(false);
    expect(loadConfig({ ...strong, NODE_ENV: "production" }).OPENAPI_ENABLED).toBe(false);
    expect(loadConfig({ ...strong, NODE_ENV: "production", OPENAPI_ENABLED: "true" }).OPENAPI_ENABLED).toBe(true);
    expect(loadConfig({ ...strong, NODE_ENV: "development", OPENAPI_ENABLED: "false" }).OPENAPI_ENABLED).toBe(false);
    expect(() => loadConfig({ ...strong, OPENAPI_ENABLED: "yes" })).toThrow(/OPENAPI_ENABLED/);
  });
});

describe("weakSecretReason", () => {
  it("accepts a generated secret", () => {
    expect(weakSecretReason("pY4Hq0w8m+Zr3Kc1Vn6Tb9Lx2Fs5Jd7Ga0Ue4Oi8Ry1=")).toBeNull();
  });

  it("names the problem without the value", () => {
    expect(weakSecretReason("tiny")).toMatch(/at least 32/);
    expect(weakSecretReason("tiny")).not.toContain("tiny");
    expect(weakSecretReason("change-me".padEnd(40, "0123456789"))).toMatch(/placeholder/);
    expect(weakSecretReason("ab".repeat(20))).toMatch(/variety/);
  });
});

describe("TRUST_PROXY (SEC-15)", () => {
  it("defaults to 0: no proxy, X-Forwarded-For ignored", () => {
    expect(loadConfig(base).TRUST_PROXY).toBe(0);
    expect(loadConfig({ ...base, TRUST_PROXY: "" }).TRUST_PROXY).toBe(0);
  });

  it("accepts a hop count or a list of proxy addresses", () => {
    expect(loadConfig({ ...base, TRUST_PROXY: "1" }).TRUST_PROXY).toBe(1);
    expect(parseTrustProxy("loopback, 10.0.0.0/8, 203.0.113.7, ::1, fd00::/8")).toEqual(["loopback", "10.0.0.0/8", "203.0.113.7", "::1", "fd00::/8"]);
  });

  it("refuses true, large hop counts and junk", () => {
    for (const v of ["true", "TRUE", "6", "-1", "1.5", "everyone", "10.0.0.0/33", "loopback,,evil"]) {
      expect(() => loadConfig({ ...base, TRUST_PROXY: v }), v).toThrow(/TRUST_PROXY/);
    }
  });
});
