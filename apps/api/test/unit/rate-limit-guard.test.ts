import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it } from "vitest";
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
const reflectorWith = (meta: Record<string, unknown>) => ({ getAllAndOverride: (k: string) => meta[k] }) as unknown as Reflector;

describe("IpRateLimitGuard", () => {
  it("throws a 429 problem with Retry-After once the route limit is used up, per address", () => {
    const guard = new IpRateLimitGuard(reflectorWith({ [RATE_LIMIT]: { limit: 2, windowSec: 60 } }));
    const a = ctx({ ip: "203.0.113.1" });
    expect(guard.canActivate(a.context)).toBe(true);
    expect(guard.canActivate(a.context)).toBe(true);
    expect(() => guard.canActivate(a.context)).toThrowError(expect.objectContaining({ problem: expect.objectContaining({ status: 429, code: "too_many_requests" }) }));
    expect(Number(a.headers["Retry-After"])).toBeGreaterThan(0);
    // another address is unaffected
    expect(guard.canActivate(ctx({ ip: "203.0.113.2" }).context)).toBe(true);
  });

  it("does not limit routes marked SkipRateLimit", () => {
    const guard = new IpRateLimitGuard(reflectorWith({ [SKIP_RATE_LIMIT]: true }));
    for (let i = 0; i < 1000; i++) expect(guard.canActivate(ctx({}).context)).toBe(true);
  });

  it("applies a generous default to routes without their own limit", () => {
    const guard = new IpRateLimitGuard(reflectorWith({}));
    const c = ctx({});
    for (let i = 0; i < 240; i++) expect(guard.canActivate(c.context)).toBe(true);
    expect(() => guard.canActivate(c.context)).toThrow();
  });
});

describe("UserRateLimitGuard", () => {
  it("ignores public routes and caps a signed-in user", () => {
    const guard = new UserRateLimitGuard(reflectorWith({}));
    expect(guard.canActivate(ctx({}).context)).toBe(true);
    const c = ctx({ principal: { userId: "u1" } });
    for (let i = 0; i < 600; i++) expect(guard.canActivate(c.context)).toBe(true);
    expect(() => guard.canActivate(c.context)).toThrow();
    expect(guard.canActivate(ctx({ principal: { userId: "u2" } }).context)).toBe(true);
  });
});
