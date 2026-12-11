import { Redis } from "ioredis";

/** What a store reports after touching one counter. `ttlMs` is the time left in the window. */
export interface WindowState {
  count: number;
  ttlMs: number;
}

/** A shared fixed-window counter store. Every method is ONE round trip and atomic on the store's side. */
export interface WindowStore {
  /** Adds one to the counter (starting a window of `windowMs` when there is none) and returns the new state. */
  hit(key: string, windowMs: number): Promise<WindowState>;
  /** Reads the counter without counting. */
  peek(key: string): Promise<WindowState>;
  reset(key: string): Promise<void>;
  close(): Promise<void>;
}

/** Increment and expiry in one atomic step, so a crash between them cannot leave a counter that never expires. */
const HIT_LUA = `
local c = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if c == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {c, ttl}`;

const PEEK_LUA = `
local c = tonumber(redis.call('GET', KEYS[1]) or '0')
return {c, redis.call('PTTL', KEYS[1])}`;

interface ScriptedRedis extends Redis {
  rlHit(key: string, windowMs: number): Promise<[number, number]>;
  rlPeek(key: string): Promise<[number, number]>;
}

/** Every command must answer within this, or the limiter treats Redis as down (so requests never hang on it). */
export const COMMAND_TIMEOUT_MS = 150;

/**
 * Redis implementation. Scripts are sent by hash (EVALSHA) and loaded on first use, so a check costs one command.
 * `enableOfflineQueue: false` makes a command fail at once while the connection is down instead of waiting.
 */
export class RedisWindowStore implements WindowStore {
  private readonly redis: ScriptedRedis;

  constructor(url: string, onError: (err: Error) => void, options: { commandTimeoutMs?: number } = {}) {
    this.redis = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      commandTimeout: options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS,
      connectTimeout: 1_000,
      retryStrategy: (times) => Math.min(times * 200, 2_000),
    }) as ScriptedRedis;
    this.redis.on("error", onError);
    this.redis.defineCommand("rlHit", { numberOfKeys: 1, lua: HIT_LUA });
    this.redis.defineCommand("rlPeek", { numberOfKeys: 1, lua: PEEK_LUA });
  }

  /** Opens the connection. Rejects when Redis is unreachable; the caller decides what that means. */
  connect(): Promise<void> {
    return this.redis.connect();
  }

  async hit(key: string, windowMs: number): Promise<WindowState> {
    const [count, ttlMs] = await this.redis.rlHit(key, windowMs);
    return { count, ttlMs };
  }

  async peek(key: string): Promise<WindowState> {
    const [count, ttlMs] = await this.redis.rlPeek(key);
    return { count, ttlMs };
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(key);
  }

  async close(): Promise<void> {
    this.redis.disconnect();
  }
}
