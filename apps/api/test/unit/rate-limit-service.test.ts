import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BREAKER_OPEN_MS, RateLimitService } from "../../src/ratelimit/rate-limit.service.js";
import type { WindowState, WindowStore } from "../../src/ratelimit/window-store.js";

/** A shared counter store with Redis semantics (INCR + PEXPIRE, PTTL) on an injected clock, and a switch to break it. */
class FakeStore implements WindowStore {
  readonly data = new Map<string, { count: number; expiresAt: number }>();
  failing = false;
  commands = 0;
  constructor(private readonly now: () => number) {}
  private live(key: string) {
    const e = this.data.get(key);
    if (e && e.expiresAt <= this.now()) this.data.delete(key);
    return this.data.get(key);
  }
  private guard() {
    this.commands += 1;
    if (this.failing) throw new Error("Command timed out");
  }
  async hit(key: string, windowMs: number): Promise<WindowState> {
    this.guard();
    let e = this.live(key);
    if (!e) {
      e = { count: 0, expiresAt: this.now() + windowMs };
      this.data.set(key, e);
    }
    e.count += 1;
    return { count: e.count, ttlMs: e.expiresAt - this.now() };
  }
  async peek(key: string): Promise<WindowState> {
    this.guard();
    const e = this.live(key);
    return e ? { count: e.count, ttlMs: e.expiresAt - this.now() } : { count: 0, ttlMs: -2 };
  }
  async reset(key: string): Promise<void> {
    this.guard();
    this.data.delete(key);
  }
  async close(): Promise<void> {}
}

let t = 1_000_000;
const clock = () => t;
const make = (store: WindowStore | null, prefix = "bull") => new RateLimitService({ prefix, secret: "unit-test-secret-value", store, now: clock });

let warn: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  t = 1_000_000;
  warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  info = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("RateLimitService, store healthy", () => {
  it("behaves like the in-process limiter for one instance", async () => {
    const l = make(new FakeStore(clock)).limiter("x", 3, 60);
    expect(await l.hit("a")).toMatchObject({ allowed: true, remaining: 2, retryAfterSec: 0, justBlocked: false });
    await l.hit("a");
    expect(await l.hit("a")).toMatchObject({ allowed: true, remaining: 0 });
    t += 10_000;
    expect(await l.hit("a")).toMatchObject({ allowed: false, remaining: 0, retryAfterSec: 50, justBlocked: true });
    expect(await l.hit("a")).toMatchObject({ allowed: false, justBlocked: false });
    expect(await l.hit("b")).toMatchObject({ allowed: true }); // another key is unaffected
    t += 50_000;
    expect(await l.hit("a")).toMatchObject({ allowed: true, remaining: 2 }); // the window is over
  });

  it("peek counts nothing and reset forgets the key", async () => {
    const l = make(new FakeStore(clock)).limiter("x", 2, 60);
    await l.hit("a");
    await l.hit("a");
    expect(await l.peek("a")).toMatchObject({ allowed: false, retryAfterSec: 60 });
    expect(await l.peek("a")).toMatchObject({ allowed: false }); // still two, not three
    await l.reset("a");
    expect(await l.peek("a")).toMatchObject({ allowed: true, remaining: 2 });
  });

  it("two instances sharing one store enforce one combined limit", async () => {
    const store = new FakeStore(clock);
    const a = make(store).limiter("route", 5, 60);
    const b = make(store).limiter("route", 5, 60);
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await (i % 2 ? a : b).hit("203.0.113.9"));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, true, true, false]);
  });

  it("tells every instance the same Retry-After, from the shared window", async () => {
    const store = new FakeStore(clock);
    const a = make(store).limiter("route", 1, 60);
    const b = make(store).limiter("route", 1, 60);
    await a.hit("k");
    t += 20_500;
    const [x, y] = [await a.hit("k"), await b.hit("k")];
    expect([x.retryAfterSec, y.retryAfterSec]).toEqual([40, 40]);
  });

  it("uses one store command per check", async () => {
    const store = new FakeStore(clock);
    const l = make(store).limiter("x", 5, 60);
    await l.hit("a");
    await l.peek("a");
    await l.reset("a");
    expect(store.commands).toBe(3);
  });

  it("keeps limits with different names apart", async () => {
    const svc = make(new FakeStore(clock));
    await svc.limiter("one", 1, 60).hit("k");
    expect(await svc.limiter("two", 1, 60).hit("k")).toMatchObject({ allowed: true });
  });

  it("namespaces keys under the prefix and never stores an address, email or id in clear", async () => {
    const store = new FakeStore(clock);
    const l = make(store, "run-7").limiter("login:pair", 5, 60);
    const secretish = ["acme|Maria.Santos@example.com|203.0.113.7", "203.0.113.7", "2001:db8:1:2::/64"];
    for (const k of secretish) await l.hit(k);
    const keys = [...store.data.keys()];
    expect(keys).toHaveLength(3);
    for (const key of keys) expect(key).toMatch(/^run-7:rl:login:pair:[0-9a-f]{32}$/);
    const joined = keys.join(" ");
    for (const part of ["maria", "santos", "example.com", "203.0", "2001"]) expect(joined.toLowerCase()).not.toContain(part);
  });

  it("derives different keys from different secrets", () => {
    const a = new RateLimitService({ prefix: "p", secret: "secret-one-secret-one", store: null });
    const b = new RateLimitService({ prefix: "p", secret: "secret-two-secret-two", store: null });
    expect(a.keyOf("n", "k")).not.toBe(b.keyOf("n", "k"));
    expect(a.keyOf("n", "k")).toBe(a.keyOf("n", "k"));
  });
});

describe("RateLimitService, store down", () => {
  it("falls back to per-instance counting, still limits, and logs once", async () => {
    const store = new FakeStore(clock);
    store.failing = true;
    const l = make(store).limiter("login:pair", 2, 60);
    expect((await l.hit("k")).allowed).toBe(true);
    expect((await l.hit("k")).allowed).toBe(true);
    expect(await l.hit("k")).toMatchObject({ allowed: false, retryAfterSec: 60 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toMatch(/timed out/i); // names the error class only
  });

  it("does not wait on the store again until the breaker closes, then recovers and logs once", async () => {
    const store = new FakeStore(clock);
    const svc = make(store);
    const l = svc.limiter("x", 100, 60);
    store.failing = true;
    await l.hit("k");
    expect(store.commands).toBe(1);
    for (let i = 0; i < 20; i++) await l.hit("k");
    expect(store.commands).toBe(1); // breaker open: no more store calls
    expect(svc.degraded).toBe(true);
    store.failing = false;
    t += BREAKER_OPEN_MS;
    await l.hit("k");
    expect(svc.degraded).toBe(false);
    expect(info).toHaveBeenCalledTimes(1);
    await l.hit("k");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("logs again for a second, separate outage", async () => {
    const store = new FakeStore(clock);
    const l = make(store).limiter("x", 100, 60);
    store.failing = true;
    await l.hit("k");
    store.failing = false;
    t += BREAKER_OPEN_MS;
    await l.hit("k");
    store.failing = true;
    await l.hit("k");
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("a closed limit answers 503 with Retry-After instead of counting per instance", async () => {
    const store = new FakeStore(clock);
    store.failing = true;
    const l = make(store).limiter("intake:company-hour", 200, 3600, { onDown: "closed" });
    await expect(l.hit("w")).rejects.toMatchObject({ problem: { status: 503, code: "rate_limit_unavailable" }, retryAfterSec: 5 });
    await expect(l.peek("w")).rejects.toMatchObject({ problem: { status: 503 } }); // breaker open path too
  });

  it("a closed limit opens again as soon as the store answers", async () => {
    const store = new FakeStore(clock);
    store.failing = true;
    const l = make(store).limiter("route", 5, 60, { onDown: "closed" });
    await expect(l.hit("k")).rejects.toThrow();
    store.failing = false;
    t += BREAKER_OPEN_MS;
    expect(await l.hit("k")).toMatchObject({ allowed: true });
  });

  it("a failed reset never throws (it runs after a successful login)", async () => {
    const store = new FakeStore(clock);
    const l = make(store).limiter("x", 2, 60);
    await l.hit("k");
    store.failing = true;
    await expect(l.reset("k")).resolves.toBeUndefined();
  });
});

describe("RateLimitService, memory mode", () => {
  it("counts per process with no store and never logs", async () => {
    const l = make(null).limiter("x", 1, 60, { onDown: "closed" });
    expect((await l.hit("k")).allowed).toBe(true);
    expect((await l.hit("k")).allowed).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("RateLimitService, boot", () => {
  it("does not fail when Redis is unreachable at boot", async () => {
    const svc = new RateLimitService({ prefix: "p", secret: "s".repeat(20), store: new FakeStore(clock), connect: async () => { throw new Error("ECONNREFUSED"); } });
    await expect(svc.onModuleInit()).resolves.toBeUndefined();
    expect(svc.degraded).toBe(true);
  });
});
