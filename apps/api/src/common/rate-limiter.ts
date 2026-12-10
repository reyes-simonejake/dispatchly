/** Result of counting one hit against a limit. */
export interface RateLimitResult {
  allowed: boolean;
  /** Hits left in the current window (0 when blocked). */
  remaining: number;
  /** Whole seconds until the window resets (at least 1 when blocked). */
  retryAfterSec: number;
  /** True for the one hit that first went over the limit in this window (to record a lockout once). */
  justBlocked?: boolean;
}

/**
 * Fixed-window counter keyed by an arbitrary string. Pure apart from its own map: time is injected so tests need
 * no timers. Memory is bounded: past `maxKeys` expired windows are dropped first, then the oldest keys, so a flood
 * of distinct keys (spoofed addresses, random emails) cannot grow the process without limit.
 *
 * In-memory means per process: with N API instances the effective limit is N times higher. Fine for the demo
 * (one instance); a shared store (Redis) is the upgrade path and would keep this interface.
 */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 50_000,
  ) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("limit must be a positive integer");
    if (!Number.isInteger(windowMs) || windowMs < 1) throw new Error("windowMs must be a positive integer");
  }

  /** Counts one hit for `key`. */
  hit(key: string): RateLimitResult {
    const t = this.now();
    let w = this.windows.get(key);
    if (!w || w.resetAt <= t) {
      if (!w && this.windows.size >= this.maxKeys) this.evict(t);
      w = { count: 0, resetAt: t + this.windowMs };
      this.windows.set(key, w);
    }
    w.count += 1;
    const allowed = w.count <= this.limit;
    return {
      allowed,
      remaining: allowed ? this.limit - w.count : 0,
      retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((w.resetAt - t) / 1000)),
      justBlocked: w.count === this.limit + 1,
    };
  }

  /** Is `key` already used up? Counts nothing. */
  peek(key: string): RateLimitResult {
    const t = this.now();
    const w = this.windows.get(key);
    const used = !w || w.resetAt <= t ? 0 : w.count;
    const allowed = used < this.limit;
    return { allowed, remaining: Math.max(0, this.limit - used), retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((w!.resetAt - t) / 1000)) };
  }

  /** Forgets a key (e.g. after a successful login clears the failure counter). */
  reset(key: string): void {
    this.windows.delete(key);
  }

  get size(): number {
    return this.windows.size;
  }

  private evict(t: number): void {
    for (const [k, w] of this.windows) if (w.resetAt <= t) this.windows.delete(k);
    // Still full: drop the oldest insertions (Map keeps insertion order) until 10% is free.
    const target = Math.floor(this.maxKeys * 0.9);
    for (const k of this.windows.keys()) {
      if (this.windows.size <= target) break;
      this.windows.delete(k);
    }
  }
}
