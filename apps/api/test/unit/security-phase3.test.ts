/**
 * Phase 3 security regressions that need no database (handoffs/2026-12-15-security-to-qa.md).
 * `it.fails` = the finding is open: the test passes while the bug exists and turns red the day it is fixed.
 * When the fix lands, change `it.fails` to `it`.
 */
import { randomBytes } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { ArgumentsHost } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config/env.js";
import { ProblemDetailsFilter } from "../../src/common/problem-details.js";

const TOKEN = "Zk3pQv8LmN2xRt7YbC4dHs9WfJ6aGe1U";

function host(path: string, routePath: string) {
  const sent: string[] = [];
  const res = { headersSent: false, status: () => res, type: () => res, setHeader: () => res, send: (b: string) => void sent.push(b) };
  const req = { method: "POST", path, url: path, route: { path: routePath } };
  return { sent, host: { switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }) } as unknown as ArgumentsHost };
}

describe("SEC-31: no credential in a 5xx log line or body", () => {
  afterEach(() => vi.restoreAllMocks());

  it.fails.each([
    ["public quote accept", `/public/quotes/${TOKEN}/accept`, "/public/quotes/:token/accept"],
    ["local photo storage", `/storage/local/${TOKEN}`, "/storage/local/:token"],
  ])("SEC-31 %s: a forced 500 logs and returns no token", (_name, path, route) => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host: h, sent } = host(path, route);
    new ProblemDetailsFilter().catch(new Error("database went away"), h);
    expect(JSON.stringify(error.mock.calls)).not.toContain(TOKEN);
    expect(sent.join("")).not.toContain(TOKEN);
  });
});

describe("SEC-37: the local photo store may not run in production by default", () => {
  const strong = {
    DATABASE_URL: "postgresql://app:pw@localhost:5432/dispatchly",
    JWT_ACCESS_SECRET: randomBytes(24).toString("hex"),
    JWT_REFRESH_SECRET: randomBytes(24).toString("hex"),
    REDIS_URL: "rediss://cache.example.test:6379",
    TRUST_PROXY: "1",
  };
  it.fails("SEC-37: NODE_ENV=production with STORAGE_DRIVER=local and no opt-in is refused", () => {
    expect(() => loadConfig({ ...strong, NODE_ENV: "production", STORAGE_DRIVER: "local", STORAGE_SIGNING_SECRET: randomBytes(24).toString("hex") })).toThrow(/STORAGE/);
  });
  it("development with the local store still boots (the demo path)", () => {
    expect(loadConfig({ ...strong, NODE_ENV: "development" }).STORAGE_DRIVER).toBe("local");
  });
});
