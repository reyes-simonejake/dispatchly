/**
 * The shared rate limiter on a real Redis (REDIS_URL): atomic counting, one command per check, TTL = window, no
 * personal data in keys, two API instances enforcing ONE limit, and the documented behaviour when Redis is down.
 * Needs Redis 7 (CI has a service; `pnpm services:up` locally). SKIP_REDIS_TESTS=true only on a machine without it.
 * Every run uses its own key prefix and deletes it afterwards.
 */
import { randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { RateLimitService } from "../../src/ratelimit/rate-limit.service.js";
import { RedisWindowStore } from "../../src/ratelimit/window-store.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, F, ownerClient, seedFixtures } from "./support.js";

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";
const DEAD_REDIS_URL = "redis://127.0.0.1:1"; // nothing listens on port 1
const SECRET = randomBytes(24).toString("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const prefix = () => `rltest-${randomBytes(6).toString("hex")}`;

async function instance(url: string, pfx: string): Promise<RateLimitService> {
  const store = new RedisWindowStore(url, () => undefined);
  const svc = new RateLimitService({ prefix: pfx, secret: SECRET, store, connect: () => store.connect() });
  await svc.onModuleInit();
  return svc;
}

async function evalshaCalls(r: Redis): Promise<number> {
  const info = await r.info("commandstats");
  return Number(/cmdstat_evalsha:calls=(\d+)/.exec(info)?.[1] ?? 0);
}

describe.skipIf(process.env.SKIP_REDIS_TESTS === "true")("the shared limiter on a real Redis", () => {
  const pfx = prefix();
  const inspect = new Redis(REDIS_URL);
  const opened: RateLimitService[] = [];
  const open = async (url = REDIS_URL, p = pfx) => {
    const s = await instance(url, p);
    opened.push(s);
    return s;
  };

  afterAll(async () => {
    const keys = await inspect.keys(`${pfx}:*`);
    if (keys.length) await inspect.del(...keys);
    await Promise.all(opened.map((s) => s.onModuleDestroy()));
    inspect.disconnect();
  });

  it("counts atomically: 100 concurrent hits on a limit of 10 allow exactly 10", async () => {
    const a = (await open()).limiter("atomic", 10, 60);
    const b = (await open()).limiter("atomic", 10, 60);
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => (i % 2 ? a : b).hit("k")));
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(results.filter((r) => r.justBlocked)).toHaveLength(1);
  });

  it("sets the expiry with the first hit, equal to the window, and the key disappears", async () => {
    const svc = await open();
    const l = svc.limiter("ttl", 5, 1);
    await l.hit("k");
    const ttl = await inspect.pttl(svc.keyOf("ttl", "k"));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(1_000);
    await sleep(1_200);
    expect(await inspect.exists(svc.keyOf("ttl", "k"))).toBe(0);
    expect(await l.hit("k")).toMatchObject({ allowed: true, remaining: 4 });
  });

  it("reports Retry-After from the remaining TTL, the same on every instance", async () => {
    const a = (await open()).limiter("retry", 1, 30);
    const b = (await open()).limiter("retry", 1, 30);
    await a.hit("k");
    await sleep(1_100);
    const [x, y] = [await a.hit("k"), await b.peek("k")];
    expect(x.allowed).toBe(false);
    expect(x.retryAfterSec).toBe(29);
    expect(y.retryAfterSec).toBe(x.retryAfterSec);
  });

  it("uses one Redis command per check (hit, peek) once the script is loaded", async () => {
    const l = (await open()).limiter("rtt", 100, 60);
    await l.hit("warm"); // the first call of each script loads it
    await l.peek("warm");
    const before = await evalshaCalls(inspect);
    await l.hit("k");
    await l.peek("k");
    expect((await evalshaCalls(inspect)) - before).toBe(2);
  });

  it("reset forgets a key", async () => {
    const l = (await open()).limiter("reset", 1, 60);
    await l.hit("k");
    expect((await l.hit("k")).allowed).toBe(false);
    await l.reset("k");
    expect((await l.hit("k")).allowed).toBe(true);
  });

  it("keeps keys under the prefix and holds no address or email in them", async () => {
    const svc = await open();
    await svc.limiter("login:pair", 5, 60).hit("acme|maria.santos@example.com|203.0.113.77");
    const keys = await inspect.keys(`${pfx}:rl:login:pair:*`);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k).toMatch(new RegExp(`^${pfx}:rl:login:pair:[0-9a-f]{32}$`));
      expect(k).not.toMatch(/maria|santos|example|203\.0/);
    }
  });

  it("is down-safe: with Redis unreachable a limit still counts per instance, quickly, and a closed one answers 503", async () => {
    const svc = await open(DEAD_REDIS_URL, prefix());
    const login = svc.limiter("login", 2, 60);
    const started = Date.now();
    expect((await login.hit("k")).allowed).toBe(true);
    expect((await login.hit("k")).allowed).toBe(true);
    expect((await login.hit("k")).allowed).toBe(false);
    await expect(svc.limiter("intake", 5, 60, { onDown: "closed" }).hit("k")).rejects.toMatchObject({ problem: { status: 503 }, retryAfterSec: 5 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(svc.degraded).toBe(true);
  });
});

describe.skipIf(process.env.SKIP_REDIS_TESTS === "true")("two API instances and one Redis", () => {
  const owner: PrismaClient = ownerClient();
  const pfx = prefix();
  const inspect = new Redis(REDIS_URL);
  const apps: Array<{ app: INestApplication; close: () => Promise<void> }> = [];
  const boot = async (env: Record<string, string>) => {
    const a = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { RATE_LIMIT_STORE: "redis", QUEUE_PREFIX: pfx, TRUST_PROXY: "1", JWT_REFRESH_SECRET: SECRET, ...env });
    apps.push(a);
    return a.app.getHttpServer();
  };

  beforeAll(async () => {
    await seedFixtures(owner);
  });
  afterAll(async () => {
    for (const a of apps) await a.close();
    const keys = await inspect.keys(`${pfx}:*`);
    if (keys.length) await inspect.del(...keys);
    inspect.disconnect();
    await cleanup(owner);
    await owner.$disconnect();
  });

  it("enforce one combined limit on a route (refresh: 60 per minute, not 60 per instance)", async () => {
    const one = await boot({ REDIS_URL });
    const two = await boot({ REDIS_URL });
    const post = (s: unknown) => request(s as never).post("/auth/refresh").set("X-Forwarded-For", "198.51.100.200").send({ refreshToken: "x".repeat(40) });
    let ok = 0;
    for (let i = 0; i < 61; i++) {
      const r = await post(i % 2 ? one : two);
      if (r.status !== 429) ok += 1;
      else expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    }
    expect(ok).toBe(60);
  });

  it("closes public intake with 503 and Retry-After while Redis is down, and keeps health and login limits", async () => {
    const down = await boot({ REDIS_URL: DEAD_REDIS_URL, QUEUE_PREFIX: prefix() });
    const lead = { widgetKey: F.widgetKey, name: "Form Visitor", phone: "0917 700 0001", cityId: F.cityA, serviceId: F.svcRegular };
    const r = await request(down).post("/leads").set("Origin", "https://app.example.test").send(lead);
    expect(r.status).toBe(503);
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    expect(r.headers["access-control-expose-headers"]).toContain("Retry-After");
    expect(r.body).toMatchObject({ status: 503, code: "rate_limit_unavailable" });
    expect(await owner.lead.count({ where: { companyId: F.company } })).toBe(0);

    await request(down).get("/health").expect(200);
    let limited = 0;
    for (let i = 0; i < 25; i++) {
      const login = await request(down).post("/auth/login").send({ email: "nobody@example.test", password: "not-a-real-password-1" });
      if (login.status === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0); // still limited per instance (20 per minute per address)
  });
});
