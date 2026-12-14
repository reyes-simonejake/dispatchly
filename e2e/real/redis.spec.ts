/**
 * The shared rate limiter with real processes: two API replicas behind a round-robin balancer, one throwaway Redis.
 *
 * Needs `REDIS_SERVER_BIN` (a redis-server binary; the project's CI uses a Redis service instead, so these tests
 * skip unless the binary is given) and the same env as the rest of the project (DATABASE_URL, built API).
 * Docker is not needed: the balancer is a few lines of node here (the nginx one is checked by deploy/lb/smoke.sh).
 * Everything started here is stopped here: this file only ever stops processes it started itself.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, request as httpRequest, type Server, type ServerResponse } from "node:http";
import { createConnection, createServer as createTcpServer } from "node:net";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { CITY, COMPANY_SLUG, randomAddress, SERVICE, USERS, visitor, WIDGET_KEY } from "../fixtures/real";

const REDIS_BIN = process.env.REDIS_SERVER_BIN;
test.skip(!REDIS_BIN, "REDIS_SERVER_BIN is not set (a throwaway redis-server binary is needed to stop and start Redis)");
test.describe.configure({ mode: "serial" });

const apiDir = process.env.REAL_API_DIR ?? fileURLToPath(new URL("../../apps/api", import.meta.url));
const children: ChildProcess[] = [];
let balancer: Server | undefined;
let redis: ChildProcess | undefined;
const served: Record<string, number> = {};
let redisPort = 0;
let replicaPorts: number[] = [];
let balancerPort = 0;
const replicaUrl = (i: number) => `http://127.0.0.1:${replicaPorts[i]}`;
const lbUrl = () => `http://127.0.0.1:${balancerPort}`;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createTcpServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function waitForPort(port: number) {
  await expect
    .poll(
      () =>
        new Promise<boolean>((resolve) => {
          const socket = createConnection({ port, host: "127.0.0.1" }, () => {
            socket.destroy();
            resolve(true);
          });
          socket.once("error", () => resolve(false));
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
}

function startRedis() {
  redis = spawn(REDIS_BIN!, ["--port", String(redisPort), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  children.push(redis);
}

async function stopRedis() {
  const proc = redis;
  if (!proc || proc.exitCode !== null) return;
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  proc.kill("SIGTERM");
  await exited;
}

/** Round-robin over the replicas, passing X-Forwarded-For through as the real balancer would (the client's own). */
function startBalancer(port: number): Promise<Server> {
  let next = 0;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const index = next++ % replicaPorts.length;
    served[String(index)] = (served[String(index)] ?? 0) + 1;
    const upstream = httpRequest({ host: "127.0.0.1", port: replicaPorts[index], path: req.url, method: req.method, headers: req.headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on("error", () => {
      res.statusCode = 502;
      res.end();
    });
    req.pipe(upstream);
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  [redisPort, balancerPort, ...replicaPorts] = [await freePort(), await freePort(), await freePort(), await freePort()];
  startRedis();
  await waitForPort(redisPort);
  const shared = {
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: process.env.DATABASE_URL!,
    REDIS_URL: `redis://127.0.0.1:${redisPort}`,
    // A prefix of its own, so these counters never meet the main project's.
    QUEUE_PREFIX: `qa-lb-${randomBytes(4).toString("hex")}`,
    LOGIN_DEFAULT_COMPANY_SLUG: COMPANY_SLUG,
    QUEUE_WORKER_ENABLED: "false",
    TRUST_PROXY: "1",
    CORS_ORIGINS: "http://localhost:5398",
    // Every replica must share this one (the limiter keys are derived from it). Fresh per run, never in the repo.
    JWT_ACCESS_SECRET: randomBytes(48).toString("base64"),
    JWT_REFRESH_SECRET: randomBytes(48).toString("base64"),
  };
  for (const port of replicaPorts) {
    children.push(spawn("node", ["dist/main.js"], { cwd: apiDir, env: { ...shared, PORT: String(port) }, stdio: "ignore" }));
  }
  for (const port of replicaPorts) await waitForPort(port);
  balancer = await startBalancer(balancerPort);
});

test.afterAll(async () => {
  await new Promise((resolve) => (balancer ? balancer.close(resolve) : resolve(undefined)));
  for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
});

const statusOf = (r: { status(): number }) => r.status();

test("two replicas behind the balancer share one limit: 60 refreshes a minute, not 120", async ({ request }) => {
  const address = randomAddress();
  const statuses: number[] = [];
  for (let i = 0; i < 70; i += 1) {
    statuses.push(
      statusOf(await request.post(`${lbUrl()}/auth/refresh`, { headers: { "x-forwarded-for": address }, data: { refreshToken: `not-a-token-${i}` } })),
    );
  }
  expect(statuses.slice(0, 60).filter((s) => s === 429)).toEqual([]);
  expect(statuses.slice(60)).toEqual(Array(10).fill(429));
  // Both replicas really took part (round robin), so a per-process counter would have allowed up to 120.
  expect(served["0"]).toBeGreaterThanOrEqual(30);
  expect(served["1"]).toBeGreaterThanOrEqual(30);
});

test("the 429 tells every replica's caller the same wait", async ({ request }) => {
  const address = randomAddress();
  for (let i = 0; i < 60; i += 1) await request.post(`${lbUrl()}/auth/refresh`, { headers: { "x-forwarded-for": address }, data: { refreshToken: "x" } });
  const a = await request.post(`${replicaUrl(0)}/auth/refresh`, { headers: { "x-forwarded-for": address }, data: { refreshToken: "x" } });
  const b = await request.post(`${replicaUrl(1)}/auth/refresh`, { headers: { "x-forwarded-for": address }, data: { refreshToken: "x" } });
  expect([a.status(), b.status()]).toEqual([429, 429]);
  expect(Number(a.headers()["retry-after"])).toBeGreaterThan(0);
  expect(Math.abs(Number(a.headers()["retry-after"]) - Number(b.headers()["retry-after"]))).toBeLessThanOrEqual(1);
});

function intake(request: import("@playwright/test").APIRequestContext, address: string) {
  const person = visitor("Redis");
  return request.post(`${lbUrl()}/leads`, {
    headers: { "x-forwarded-for": address, "user-agent": person.userAgent },
    data: { widgetKey: WIDGET_KEY, cityId: CITY.portMarisol, serviceId: SERVICE.deepClean, name: person.name, phone: person.phone, attribution: {} },
  });
}

test("with Redis down the public form closes (503 with Retry-After), sign-in stays limited and /health stays up", async ({ request }) => {
  expect((await intake(request, randomAddress())).status()).toBe(201);
  await stopRedis();

  // The first requests after the stop may need one command timeout before the limiter notices; poll, no fixed sleep.
  await expect
    .poll(async () => (await intake(request, randomAddress())).status(), { timeout: 20_000 })
    .toBe(503);
  const closed = await intake(request, randomAddress());
  expect(closed.status()).toBe(503);
  expect(closed.headers()["retry-after"]).toBeTruthy();
  expect(await closed.json()).toMatchObject({ code: "rate_limit_unavailable" });

  expect((await request.get(`${lbUrl()}/health`)).status()).toBe(200);

  // Everything but the public form falls back to a counter per replica: still limited, never a 500, never unlimited.
  const address = randomAddress();
  const login: number[] = [];
  for (let i = 0; i < 30; i += 1) {
    login.push(
      statusOf(
        await request.post(`${replicaUrl(0)}/auth/login`, {
          headers: { "x-forwarded-for": address },
          data: { email: `nobody${i}@example.test`, password: "wrong-password", companySlug: COMPANY_SLUG },
        }),
      ),
    );
  }
  expect(login).toContain(429);
  expect(login.filter((s) => s >= 500)).toEqual([]);

  // A real sign-in still works while Redis is away.
  const ok = await request.post(`${lbUrl()}/auth/login`, {
    headers: { "x-forwarded-for": randomAddress() },
    data: { email: USERS.managerA, password: process.env.SEED_PASSWORD ?? "demo-password", companySlug: COMPANY_SLUG },
  });
  expect(ok.status()).toBe(200);
});

test("when Redis comes back the form reopens and the limit is shared again", async ({ request }) => {
  startRedis();
  await waitForPort(redisPort);
  // The limiter probes again after a few seconds.
  await expect.poll(async () => (await intake(request, randomAddress())).status(), { timeout: 30_000 }).toBe(201);

  const address = randomAddress();
  const statuses: number[] = [];
  for (let i = 0; i < 70; i += 1) {
    statuses.push(statusOf(await request.post(`${lbUrl()}/auth/refresh`, { headers: { "x-forwarded-for": address }, data: { refreshToken: `again-${i}` } })));
  }
  expect(statuses.slice(0, 60).filter((s) => s === 429)).toEqual([]);
  expect(statuses.slice(60)).toEqual(Array(10).fill(429));
});
