import { describe, expect, it } from "vitest";
import { FixedWindowLimiter } from "../../src/common/rate-limiter.js";

describe("FixedWindowLimiter", () => {
  it("allows up to the limit, then blocks with a retry time", () => {
    let t = 1_000_000;
    const l = new FixedWindowLimiter(3, 60_000, () => t);
    expect([1, 2, 3].map(() => l.hit("a").allowed)).toEqual([true, true, true]);
    const blocked = l.hit("a");
    expect(blocked).toMatchObject({ allowed: false, remaining: 0 });
    expect(blocked.retryAfterSec).toBe(60);
    t += 30_000;
    expect(l.hit("a").retryAfterSec).toBe(30);
  });

  it("counts keys separately and resets after the window", () => {
    let t = 0;
    const l = new FixedWindowLimiter(1, 1000, () => t);
    expect(l.hit("a").allowed).toBe(true);
    expect(l.hit("b").allowed).toBe(true);
    expect(l.hit("a").allowed).toBe(false);
    t = 1000;
    expect(l.hit("a").allowed).toBe(true);
  });

  it("reports remaining hits and can forget a key", () => {
    const l = new FixedWindowLimiter(2, 1000, () => 0);
    expect(l.hit("k").remaining).toBe(1);
    expect(l.hit("k").remaining).toBe(0);
    l.reset("k");
    expect(l.hit("k").remaining).toBe(1);
  });

  it("never holds more than maxKeys, however many distinct keys arrive", () => {
    let t = 0;
    const l = new FixedWindowLimiter(5, 1000, () => t, 100);
    for (let i = 0; i < 10_000; i++) l.hit(`ip-${i}`);
    expect(l.size).toBeLessThanOrEqual(100);
    t = 5000;
    l.hit("fresh");
    expect(l.size).toBeLessThanOrEqual(100);
  });

  it("rejects nonsense limits", () => {
    expect(() => new FixedWindowLimiter(0, 1000)).toThrow();
    expect(() => new FixedWindowLimiter(1, 0)).toThrow();
  });
});

describe("FixedWindowLimiter.peek", () => {
  it("reports whether a key is used up without counting", () => {
    let t = 0;
    const l = new FixedWindowLimiter(1, 1000, () => t);
    expect(l.peek("k").allowed).toBe(true);
    expect(l.peek("k").allowed).toBe(true);
    l.hit("k");
    expect(l.peek("k")).toMatchObject({ allowed: false, retryAfterSec: 1 });
    t = 1000;
    expect(l.peek("k").allowed).toBe(true);
  });
});
