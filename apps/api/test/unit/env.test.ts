import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/env.js";

const base = {
  DATABASE_URL: "postgresql://app:pw@localhost:5432/dispatchly",
  JWT_ACCESS_SECRET: "local-dev-secret-0123456789",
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

  it("disables /docs in production unless asked", () => {
    const prod = { ...base, NODE_ENV: "production", JWT_ACCESS_SECRET: "x".repeat(40) };
    expect(loadConfig(prod).OPENAPI_ENABLED).toBe(false);
    expect(loadConfig({ ...prod, OPENAPI_ENABLED: "true" }).OPENAPI_ENABLED).toBe(true);
  });

  it("refuses a placeholder or short JWT secret in production", () => {
    expect(() => loadConfig({ ...base, NODE_ENV: "production", JWT_ACCESS_SECRET: "change-me" })).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadConfig({ ...base, NODE_ENV: "production" })).toThrow(/at least 32/);
  });

  it("rejects a non-postgres URL and an injectable role name", () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: "mysql://x" })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, DB_APP_ROLE: 'app"; DROP TABLE leads; --' })).toThrow(/DB_APP_ROLE/);
  });

  it("never echoes secret values in the error", () => {
    const secretUrl = "mysql://user:s3cr3t-pass@db.internal/x";
    try {
      loadConfig({ DATABASE_URL: secretUrl, JWT_ACCESS_SECRET: "short" });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain("s3cr3t-pass");
      expect(String(err)).not.toContain("short");
      expect(String(err)).toMatch(/DATABASE_URL/);
    }
  });
});
