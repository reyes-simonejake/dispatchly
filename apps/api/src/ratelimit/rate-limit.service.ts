import { createHmac } from "node:crypto";
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { ProblemException } from "../common/problem-details.js";
import { FixedWindowLimiter, type RateLimitResult } from "../common/rate-limiter.js";
import type { WindowStore } from "./window-store.js";

/** After a failed Redis call, skip Redis for this long (and answer from the fallback) before probing again. */
export const BREAKER_OPEN_MS = 5_000;

/** What a limit does when the shared store cannot be reached. */
export type DownPolicy =
  /** Count per instance in memory (still limits, but N instances allow N times as many). The default. */
  | "memory"
  /** Refuse with 503 + Retry-After. For the public, unauthenticated intake, where an unlimited door is worse than a closed one. */
  | "closed";

export interface LimiterOptions {
  onDown?: DownPolicy;
}

export interface RateLimitServiceOptions {
  /** Key prefix, normally QUEUE_PREFIX. Keys are `<prefix>:rl:<name>:<hash>`. */
  prefix: string;
  /** Secret for hashing the identifying part of every key (addresses, emails, ids never appear in Redis). */
  secret: string;
  /** null = count per process only (RATE_LIMIT_STORE=memory). */
  store: WindowStore | null;
  now?: () => number;
  /** Opens the store's connection at boot. Optional. */
  connect?: () => Promise<void>;
}

/** 503 for a fail-closed limit while the shared store is down. */
export function rateLimitUnavailable(retryAfterSec: number): ProblemException {
  return new ProblemException(
    {
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      detail: `This is temporarily unavailable. Try again in ${retryAfterSec} seconds.`,
      code: "rate_limit_unavailable",
    },
    retryAfterSec,
  );
}

/** A named limit: ONE shared counter per key, with a per-process fallback. All methods are async (one round trip). */
export class SharedLimiter {
  private readonly fallback: FixedWindowLimiter;
  readonly windowMs: number;

  constructor(
    private readonly service: RateLimitService,
    readonly name: string,
    readonly limit: number,
    readonly windowSec: number,
    private readonly onDown: DownPolicy,
  ) {
    this.windowMs = windowSec * 1000;
    this.fallback = new FixedWindowLimiter(limit, this.windowMs, () => service.now());
  }

  /** Counts one hit for `key`. */
  hit(key: string): Promise<RateLimitResult> {
    const k = this.service.keyOf(this.name, key);
    return this.service.run(
      this.onDown,
      async (store) => this.toResult(await store.hit(k, this.windowMs), true),
      () => this.fallback.hit(key),
    );
  }

  /** Is `key` already used up? Counts nothing. */
  peek(key: string): Promise<RateLimitResult> {
    const k = this.service.keyOf(this.name, key);
    return this.service.run(
      this.onDown,
      async (store) => this.toResult(await store.peek(k), false),
      () => this.fallback.peek(key),
    );
  }

  /** Forgets a key (a good login clears its failure counter). A store failure is logged, never thrown: this runs after success. */
  async reset(key: string): Promise<void> {
    this.fallback.reset(key);
    const k = this.service.keyOf(this.name, key);
    await this.service.run("memory", (store) => store.reset(k), () => undefined);
  }

  private toResult(s: { count: number; ttlMs: number }, counted: boolean): RateLimitResult {
    const allowed = counted ? s.count <= this.limit : s.count < this.limit;
    const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil(Math.max(0, s.ttlMs) / 1000));
    const result: RateLimitResult = { allowed, remaining: allowed ? Math.max(0, this.limit - s.count) : 0, retryAfterSec };
    if (counted) result.justBlocked = s.count === this.limit + 1;
    return result;
  }
}

/**
 * The one place API limits are counted (SEC-15/16 and the load-balancer requirement). Counters live in Redis, so
 * every API instance shares them; a check is one atomic round trip. Redis is never allowed to turn into 500s or
 * hangs: calls time out fast, and after a failure the service answers from per-process counters for a few seconds
 * before probing again (a breaker, so an outage costs one timeout, not one per request). It logs once when the
 * store goes down and once when it is back. Limits marked `onDown: "closed"` refuse with 503 instead.
 */
@Injectable()
export class RateLimitService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(RateLimitService.name);
  private readonly limiters = new Map<string, SharedLimiter>();
  private readonly hmacKey: Buffer;
  private readonly prefix: string;
  private readonly store: WindowStore | null;
  private readonly nowFn: () => number;
  private readonly connectFn: (() => Promise<void>) | undefined;
  private down = false;
  private openUntil = 0;
  private probing = false;

  constructor(options: RateLimitServiceOptions) {
    this.prefix = options.prefix;
    this.store = options.store;
    this.nowFn = options.now ?? Date.now;
    this.connectFn = options.connect;
    this.hmacKey = createHmac("sha256", options.secret).update("rate-limit-key:v1").digest();
  }

  async onModuleInit(): Promise<void> {
    // Never block or fail boot on Redis: /health must answer while it is down. The first checks fall back until it connects.
    await this.connectFn?.().catch((err: Error) => this.markDown(err));
  }

  async onModuleDestroy(): Promise<void> {
    await this.store?.close().catch(() => undefined);
  }

  now(): number {
    return this.nowFn();
  }

  /** True while limits are being answered from per-process counters because the shared store is unreachable. */
  get degraded(): boolean {
    return this.down;
  }

  /** The named limiter, created on first use. Same name and numbers always return the same instance. */
  limiter(name: string, limit: number, windowSec: number, options: LimiterOptions = {}): SharedLimiter {
    const id = `${name}|${limit}|${windowSec}|${options.onDown ?? "memory"}`;
    let l = this.limiters.get(id);
    if (!l) {
      l = new SharedLimiter(this, name, limit, windowSec, options.onDown ?? "memory");
      this.limiters.set(id, l);
    }
    return l;
  }

  /** `<prefix>:rl:<name>:<hash>`. The identifying part (address, email, user id) is only ever stored hashed. */
  keyOf(name: string, key: string): string {
    return `${this.prefix}:rl:${name}:${createHmac("sha256", this.hmacKey).update(key).digest("hex").slice(0, 32)}`;
  }

  /** Runs `viaStore` against the shared store when it is usable, otherwise `fallback` (or throws 503 when closed). */
  async run<T>(policy: DownPolicy, viaStore: (store: WindowStore) => Promise<T>, fallback: () => T): Promise<T> {
    const store = this.store;
    if (!store) return fallback();
    const t = this.nowFn();
    const tryStore = t >= this.openUntil && !(this.down && this.probing);
    if (tryStore) {
      const probe = this.down;
      if (probe) this.probing = true;
      try {
        const out = await viaStore(store);
        if (this.down) this.markUp();
        return out;
      } catch (err) {
        this.markDown(err);
      } finally {
        if (probe) this.probing = false;
      }
    }
    if (policy === "closed") throw rateLimitUnavailable(Math.max(1, Math.ceil(BREAKER_OPEN_MS / 1000)));
    return fallback();
  }

  private markDown(err: unknown): void {
    this.openUntil = this.nowFn() + BREAKER_OPEN_MS;
    if (this.down) return;
    this.down = true;
    // Name only: an error message can carry the connection URL.
    this.log.warn(`shared rate limiter unreachable (${err instanceof Error ? err.name : "error"}); counting per instance, public intake is closed until it is back`);
  }

  private markUp(): void {
    this.down = false;
    this.openUntil = 0;
    this.log.log("shared rate limiter reachable again");
  }
}
