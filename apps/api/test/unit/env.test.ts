import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig, parseTrustProxy, weakSecretReason } from "../../src/config/env.js";

const SECRET = "local-dev-secret-0123456789abcdefXYZ";
/** SEC-37: what every production config now needs for photos. */
const PROD_STORAGE = { STORAGE_SIGNING_SECRET: "storage-sign-0123456789abcdefLMNOP", STORAGE_ALLOW_LOCAL_IN_PRODUCTION: "true" };
const base = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://app:pw@localhost:5432/dispatchly",
  JWT_ACCESS_SECRET: SECRET,
  JWT_REFRESH_SECRET: "local-dev-refresh-0123456789abcdefQRS",
  REDIS_URL: "redis://localhost:6379",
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
      loadConfig({ NODE_ENV: "production", DATABASE_URL: secretUrl, JWT_ACCESS_SECRET: "tiny-key", JWT_REFRESH_SECRET: "tiny-too", REDIS_URL: "redis://localhost:6379" });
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
    const strong = { ...base, JWT_ACCESS_SECRET: randomBytes(24).toString("hex"), JWT_REFRESH_SECRET: randomBytes(24).toString("hex"), REDIS_URL: "rediss://cache.example.test:6379" };
    expect(loadConfig({ ...strong, NODE_ENV: "development" }).OPENAPI_ENABLED).toBe(true);
    expect(loadConfig({ ...strong, NODE_ENV: "test" }).OPENAPI_ENABLED).toBe(false);
    expect(loadConfig({ ...strong, ...PROD_STORAGE, NODE_ENV: "production", TRUST_PROXY: "1" }).OPENAPI_ENABLED).toBe(false);
    expect(loadConfig({ ...strong, ...PROD_STORAGE, NODE_ENV: "production", TRUST_PROXY: "1", OPENAPI_ENABLED: "true" }).OPENAPI_ENABLED).toBe(true);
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

describe("JWT_REFRESH_SECRET, REDIS_URL and queue settings (Phase 2)", () => {
  it.each(["development", "test", "production"])("refuses a missing, weak or placeholder refresh secret with NODE_ENV=%s", (NODE_ENV) => {
    const rest = { ...base, NODE_ENV, REDIS_URL: "rediss://cache.example.test:6379" };
    const { JWT_REFRESH_SECRET: _omit, ...withoutRefresh } = rest;
    expect(() => loadConfig(withoutRefresh)).toThrow(/JWT_REFRESH_SECRET: is required/);
    for (const JWT_REFRESH_SECRET of ["change-me", "short", "x".repeat(40), "change-me".padEnd(40, "0123456789")]) {
      expect(() => loadConfig({ ...rest, JWT_REFRESH_SECRET }), JWT_REFRESH_SECRET).toThrow(/JWT_REFRESH_SECRET/);
    }
  });

  it("refuses a refresh secret equal to the access secret, without echoing it", () => {
    try {
      loadConfig({ ...base, JWT_REFRESH_SECRET: SECRET });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).toMatch(/JWT_REFRESH_SECRET: must differ from JWT_ACCESS_SECRET/);
      expect(String(err)).not.toContain(SECRET);
    }
  });

  it("requires REDIS_URL (no inline fallback) and a redis URL", () => {
    const { REDIS_URL: _omit, ...without } = base;
    expect(() => loadConfig(without)).toThrow(/REDIS_URL: is required/);
    expect(() => loadConfig({ ...base, REDIS_URL: "http://localhost:6379" })).toThrow(/REDIS_URL/);
    expect(loadConfig({ ...base, REDIS_URL: "rediss://default:pw@cache.example.test:6379" }).REDIS_URL).toContain("rediss://");
  });

  it("requires TLS to Redis in production only", () => {
    expect(() => loadConfig({ ...base, NODE_ENV: "production", REDIS_URL: "redis://cache.example.test:6379" })).toThrow(/REDIS_URL: must use TLS/);
    expect(loadConfig({ ...base, ...PROD_STORAGE, NODE_ENV: "production", TRUST_PROXY: "1", REDIS_URL: "rediss://cache.example.test:6379" }).NODE_ENV).toBe("production");
    expect(loadConfig({ ...base, NODE_ENV: "development" }).REDIS_URL).toBe("redis://localhost:6379");
  });

  it("never echoes the Redis URL (it carries a password)", () => {
    try {
      loadConfig({ ...base, REDIS_URL: "mysql://default:hunter2-pass@cache.example.test:6379" });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain("hunter2-pass");
    }
  });

  it("bounds the refresh lifetime, defaults it and parses the worker switch", () => {
    expect(loadConfig(base).JWT_REFRESH_TTL_DAYS).toBe(7);
    expect(() => loadConfig({ ...base, JWT_REFRESH_TTL_DAYS: "0" })).toThrow(/JWT_REFRESH_TTL_DAYS/);
    expect(() => loadConfig({ ...base, JWT_REFRESH_TTL_DAYS: "31" })).toThrow(/JWT_REFRESH_TTL_DAYS/);
    expect(loadConfig(base).QUEUE_WORKER_ENABLED).toBe(true);
    expect(loadConfig({ ...base, QUEUE_WORKER_ENABLED: "false" }).QUEUE_WORKER_ENABLED).toBe(false);
    expect(() => loadConfig({ ...base, QUEUE_WORKER_ENABLED: "maybe" })).toThrow(/QUEUE_WORKER_ENABLED/);
  });

  it("validates the default login company slug", () => {
    expect(loadConfig({ ...base, LOGIN_DEFAULT_COMPANY_SLUG: "lumbayan-demo" }).LOGIN_DEFAULT_COMPANY_SLUG).toBe("lumbayan-demo");
    expect(() => loadConfig({ ...base, LOGIN_DEFAULT_COMPANY_SLUG: "Bad Slug" })).toThrow(/LOGIN_DEFAULT_COMPANY_SLUG/);
  });
});

describe("SEC-26: TRUST_PROXY in production", () => {
  const prod = () => ({
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://unit@localhost:5432/none",
    JWT_ACCESS_SECRET: randomBytes(32).toString("base64url"),
    JWT_REFRESH_SECRET: randomBytes(32).toString("base64url"),
    REDIS_URL: "rediss://cache.example.test:6379",
    ...PROD_STORAGE,
  });
  it("must be stated", () => {
    expect(() => loadConfig(prod())).toThrow(/TRUST_PROXY: must be set in production/);
    expect(loadConfig({ ...prod(), TRUST_PROXY: "1" }).TRUST_PROXY).toBe(1);
    expect(loadConfig({ ...prod(), TRUST_PROXY: "0" }).TRUST_PROXY).toBe(0);
  });
  it("defaults to 0 elsewhere", () => {
    expect(loadConfig({ ...prod(), NODE_ENV: "development" }).TRUST_PROXY).toBe(0);
  });
});

describe("SEC-37: photo storage in production", () => {
  const prod = (extra: Record<string, string> = {}) => ({
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://unit@localhost:5432/none",
    JWT_ACCESS_SECRET: randomBytes(32).toString("base64url"),
    JWT_REFRESH_SECRET: randomBytes(32).toString("base64url"),
    REDIS_URL: "rediss://cache.example.test:6379",
    TRUST_PROXY: "1",
    ...extra,
  });
  it("needs a signing secret", () => {
    expect(() => loadConfig(prod({ STORAGE_ALLOW_LOCAL_IN_PRODUCTION: "true" }))).toThrow(/STORAGE_SIGNING_SECRET: must be set in production/);
  });
  it("refuses the local store unless explicitly allowed", () => {
    const secret = { STORAGE_SIGNING_SECRET: randomBytes(32).toString("base64url") };
    expect(() => loadConfig(prod(secret))).toThrow(/STORAGE_DRIVER: local photo storage is not for production/);
    expect(() => loadConfig(prod({ ...secret, STORAGE_ALLOW_LOCAL_IN_PRODUCTION: "false" }))).toThrow(/STORAGE_DRIVER/);
    expect(loadConfig(prod({ ...secret, STORAGE_ALLOW_LOCAL_IN_PRODUCTION: "true" })).STORAGE_ALLOW_LOCAL_IN_PRODUCTION).toBe(true);
  });
  it("changes nothing outside production", () => {
    expect(loadConfig({ ...prod(), NODE_ENV: "development" }).STORAGE_SIGNING_SECRET).toBeUndefined();
  });
});
