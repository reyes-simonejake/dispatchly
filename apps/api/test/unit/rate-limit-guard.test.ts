import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import { RateLimitService } from "../../src/ratelimit/rate-limit.service.js";
import { IpRateLimitGuard, RATE_LIMIT, SKIP_RATE_LIMIT, UserRateLimitGuard } from "../../src/common/rate-limit.guard.js";

function ctx(opts: { ip?: string; principal?: { userId: string }; handler?: () => void }) {
  const headers: Record<string, string> = {};
  const handler = opts.handler ?? function h() {};
  return {
    headers,
    context: {
      getType: () => "http",
      getHandler: () => handler,
      getClass: () => class C {},
      switchToHttp: () => ({
        getRequest: () => ({ ip: opts.ip ?? "203.0.113.7", principal: opts.principal }),
        getResponse: () => ({ setHeader: (k: string, v: string) => (headers[k] = v) }),
      }),
    } as unknown as ExecutionContext,
  };
}
const memoryLimits = () => new RateLimitService({ prefix: "t", secret: "unit-test-secret-value", store: null });
const reflectorWith = (meta: Record<string, unknown>) => ({ getAllAndOverride: (k: string) => meta[k] }) as unknown as Reflector;

describe("IpRateLimitGuard", () => {
  it("throws a 429 problem with Retry-After once the route limit is used up, per address", async () => {
    const guard = new IpRateLimitGuard(reflectorWith({ [RATE_LIMIT]: { limit: 2, windowSec: 60 } }), memoryLimits());
    const a = ctx({ ip: "203.0.113.1" });
    expect(await guard.canActivate(a.context)).toBe(true);
    expect(await guard.canActivate(a.context)).toBe(true);
    await expect(guard.canActivate(a.context)).rejects.toMatchObject({ problem: { status: 429, code: "too_many_requests" } });
    expect(Number(a.headers["Retry-After"])).toBeGreaterThan(0);
    // another address is unaffected
    expect(await guard.canActivate(ctx({ ip: "203.0.113.2" }).context)).toBe(true);
  });

  it("does not limit routes marked SkipRateLimit", async () => {
    const guard = new IpRateLimitGuard(reflectorWith({ [SKIP_RATE_LIMIT]: true }), memoryLimits());
    for (let i = 0; i < 1000; i++) expect(await guard.canActivate(ctx({}).context)).toBe(true);
  });

  it("applies a generous default to routes without their own limit", async () => {
    const guard = new IpRateLimitGuard(reflectorWith({}), memoryLimits());
    const c = ctx({});
    for (let i = 0; i < 240; i++) expect(await guard.canActivate(c.context)).toBe(true);
    await expect(guard.canActivate(c.context)).rejects.toThrow();
  });
});

describe("UserRateLimitGuard", () => {
  it("ignores public routes and caps a signed-in user", async () => {
    const guard = new UserRateLimitGuard(reflectorWith({}), memoryLimits());
    expect(await guard.canActivate(ctx({}).context)).toBe(true);
    const c = ctx({ principal: { userId: "u1" } });
    for (let i = 0; i < 600; i++) expect(await guard.canActivate(c.context)).toBe(true);
    await expect(guard.canActivate(c.context)).rejects.toThrow();
    expect(await guard.canActivate(ctx({ principal: { userId: "u2" } }).context)).toBe(true);
  });
});

describe("IpRateLimitGuard with the shared store down", () => {
  const brokenStore = {
    hit: async () => { throw new Error("down"); },
    peek: async () => { throw new Error("down"); },
    reset: async () => { throw new Error("down"); },
    close: async () => undefined,
  };
  const limits = () => new RateLimitService({ prefix: "t", secret: "unit-test-secret-value", store: brokenStore });

  it("closes a route marked onDown closed with a 503 (the filter adds Retry-After)", async () => {
    const guard = new IpRateLimitGuard(reflectorWith({ [RATE_LIMIT]: { limit: 10, windowSec: 60, onDown: "closed" } }), limits());
    await expect(guard.canActivate(ctx({}).context)).rejects.toMatchObject({ problem: { status: 503, code: "rate_limit_unavailable" }, retryAfterSec: 5 });
  });

  it("keeps limiting other routes per instance instead of failing", async () => {
    const guard = new IpRateLimitGuard(reflectorWith({ [RATE_LIMIT]: { limit: 2, windowSec: 60 } }), limits());
    const c = ctx({});
    expect(await guard.canActivate(c.context)).toBe(true);
    expect(await guard.canActivate(c.context)).toBe(true);
    await expect(guard.canActivate(c.context)).rejects.toMatchObject({ problem: { status: 429 } });
  });
});
