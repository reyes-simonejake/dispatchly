/**
 * Real-API helpers for jobs: a signed-in caller, a booked job at any time (relative to now), the crew finishing it, and, for the one thing
 * the API cannot do (move a finished job 48 hours into the past), a direct update as the database owner. Fictional data only.
 */
import { randomInt } from "node:crypto";
import { createRequire } from "node:module";
import { type APIRequestContext, type APIResponse, expect } from "@playwright/test";
import { API_URL, bearer, CITY, PASSWORD, SERVICE } from "./real";

const COMPANY = "lumbayan-demo";

export interface Caller {
  token: string;
  userId: string;
  get(path: string): Promise<APIResponse>;
  post(path: string, data?: object): Promise<APIResponse>;
  patch(path: string, data?: object): Promise<APIResponse>;
  del(path: string): Promise<APIResponse>;
}

/** A private request context whose requests come from their own address, so the per-address sign-in limit never leaks between tests. */
export function callerFor(api: APIRequestContext, token: string, userId: string): Caller {
  return {
    token,
    userId,
    get: (path) => api.get(`${API_URL}${path}`, { headers: bearer(token) }),
    post: (path, data = {}) => api.post(`${API_URL}${path}`, { headers: bearer(token), data }),
    patch: (path, data = {}) => api.patch(`${API_URL}${path}`, { headers: bearer(token), data }),
    del: (path) => api.delete(`${API_URL}${path}`, { headers: bearer(token) }),
  };
}

export async function signInAs(api: APIRequestContext, email: string): Promise<Caller> {
  const r = await api.post(`${API_URL}/auth/login`, { data: { email, password: PASSWORD, companySlug: COMPANY } });
  expect(r.status(), `sign in as ${email}`).toBe(200);
  const body = await r.json();
  return callerFor(api, body.accessToken, body.session.user.id);
}

export const body = async (r: { text(): Promise<string> }) => r.text();

export interface BookedJob {
  jobId: string;
  startsAt: string;
  endsAt: string;
  quoteId: string;
}

export const ADDRESS_LINES = { contactName: "Mila Qa-Contact", accessNotes: "Gate code is 0000 (qa fixture)" };

/** A quote for the customer, sent and accepted by the customer (typing a name), ready to book. */
export async function acceptedQuote(api: APIRequestContext, manager: Caller, customerId: string, unitPriceMinor = 100_000): Promise<{ id: string; publicToken: string }> {
  const created = await manager.post("/quotes", { cityId: CITY.santaAurelia, customerId, lines: [{ description: "Qa window clean", unitPriceMinor, qty: 1 }] });
  expect(created.status(), await body(created)).toBe(201);
  const quote = await created.json();
  const sent = await manager.post(`/quotes/${quote.id}/send`);
  expect(sent.status(), await body(sent)).toBe(200);
  const publicToken = (await sent.json()).publicToken as string;
  // The public answer is limited per address and browser: each call comes from its own, as real customers do.
  const accepted = await api.post(`${API_URL}/public/quotes/${publicToken}/accept`, { data: { name: "Teresa Villanueva" }, headers: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  expect(accepted.status(), await body(accepted)).toBe(200);
  return { id: quote.id, publicToken };
}

/**
 * Quote sent and accepted, then booked for `crewUserId` at `startsAt` (a Date) for two hours. Booked with a manager's override reason when
 * the time clashes with something else or falls outside working hours: the test is about the address window, not the calendar.
 */
export async function bookJob(api: APIRequestContext, manager: Caller, customerId: string, crewUserId: string, startsAt: Date, place: string | { addressId: string }): Promise<BookedJob> {
  const quote = await acceptedQuote(api, manager, customerId);

  const slot = { startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 2 * 3_600_000).toISOString() };
  const input = { quoteId: quote.id, ...(typeof place === "string" ? { address: { line1: place, postcode: "1001", ...ADDRESS_LINES } } : { addressId: place.addressId }), serviceId: SERVICE.deepClean, ...slot, crewUserIds: [crewUserId], allowOutsideArea: true };
  let r = await manager.post("/bookings", input);
  if (r.status() === 409) r = await manager.post("/bookings", { ...input, override: { reason: `Qa fixture, address window test ${randomInt(1000, 9999)}` } });
  expect(r.status(), await body(r)).toBe(201);
  return { jobId: (await r.json()).job.id, quoteId: quote.id, ...slot };
}

/** Start, tick every required step, finish: the crew's way to DONE. */
export async function finishJob(crew: Caller, jobId: string) {
  const start = await crew.post(`/crew/jobs/${jobId}/start`);
  expect(start.status(), await body(start)).toBe(200);
  const detail = await (await crew.get(`/crew/jobs/${jobId}`)).json();
  for (const item of detail.checklist.filter((i: { required: boolean }) => i.required)) {
    const t = await crew.patch(`/crew/jobs/${jobId}/checklist/${item.id}`, { done: true });
    expect(t.status(), await body(t)).toBe(200);
  }
  const done = await crew.post(`/crew/jobs/${jobId}/finish`);
  expect(done.status(), await body(done)).toBe(200);
}

/** The first customer of Santa Aurelia in the seed. */
export async function firstCustomerId(manager: Caller): Promise<string> {
  const list = await manager.get(`/customers?cityId=${CITY.santaAurelia}&pageSize=5`);
  expect(list.status(), await body(list)).toBe(200);
  return (await list.json()).items[0].id;
}

const hours = (h: number) => new Date(Date.now() + h * 3_600_000);
/** `now + h hours`, for example `inHours(25)` or `inHours(-2)`. */
export const inHours = hours;

type OwnerDb = { $transaction(q: unknown[]): Promise<unknown>; $executeRawUnsafe(sql: string, ...v: unknown[]): unknown; $queryRawUnsafe(sql: string, ...v: unknown[]): Promise<unknown[]>; $disconnect(): Promise<void> };
let owner: OwnerDb | undefined;

/**
 * Moves times of one job as the database owner (the API has no way to put a finished job 48 hours in the past). The window is judged by the
 * database clock, so the new values are expressed against now(). `set` is a fixed SQL fragment written in the test, never user input.
 * Needs a login that owns the tables: DIRECT_URL (the migration login) in CI and locally.
 */
function ownerDb(): OwnerDb {
  const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("the owner connection needs DIRECT_URL or DATABASE_URL");
  if (!owner) {
    const { PrismaClient } = createRequire(new URL("../../prisma/package.json", import.meta.url))("@prisma/client") as { PrismaClient: new (o: object) => OwnerDb };
    owner = new PrismaClient({ datasources: { db: { url } } });
  }
  return owner;
}

/** A read as the database owner (for facts the API does not expose, such as audit rows). `sql` is a fixed statement written in the test. */
export async function ownerRows<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
  return (await ownerDb().$queryRawUnsafe(sql, ...params)) as T[];
}

export async function ownerUpdateJob(jobId: string, set: string) {
  const owner = ownerDb();
  await owner.$transaction([
    owner.$executeRawUnsafe("SET LOCAL session_replication_role = replica"),
    owner.$executeRawUnsafe(`UPDATE "jobs" SET ${set} WHERE id = $1::uuid`, jobId),
  ]);
}
export async function closeOwner() {
  await owner?.$disconnect();
  owner = undefined;
}

/**
 * True when a 2 hour job starting at `startMs` is inside the seeded partner team person's hours (Mon, Wed, Fri 08:00 to 16:00, Manila). Since PR #78 a
 * reopen is checked against working hours like a booking (409 schedule_conflict, OUTSIDE_HOURS), so jobs a test later reopens must start in them.
 */
export function inWorkingHours(startMs: number): boolean {
  const manila = new Date(startMs + 8 * 3_600_000); // Manila has no daylight saving: UTC+8 all year
  const day = manila.getUTCDay();
  // Seconds and milliseconds count: a 14:00:03 start ends at 16:00:03, which is outside the shift (it flaked as OUTSIDE_HOURS).
  const hour = manila.getUTCHours() + manila.getUTCMinutes() / 60 + manila.getUTCSeconds() / 3600 + manila.getUTCMilliseconds() / 3_600_000;
  return [1, 3, 5].includes(day) && hour >= 8 && hour + 2 <= 16;
}

/** A random start (a Date) `minDays` to `maxDays` ahead inside the partner person's working hours; see {@link inWorkingHours}. */
export function workingStart(minDays: number, maxDays: number): Date {
  for (let i = 0; i < 1000; i++) {
    const start = Date.now() + randomInt(minDays, maxDays) * 86_400_000 + randomInt(0, 24) * 3_600_000 + randomInt(0, 4) * 900_000;
    if (inWorkingHours(start)) return new Date(start);
  }
  throw new Error("no working-hours start found");
}

/**
 * A random start `minDays` to `maxDays` ahead inside the partner person's working hours at which `userId` has no job (any status but CANCELLED, so a
 * finished job that a test later reopens cannot collide either) within 3 hours either side, found with a read as the owner. Plain random starts
 * collide now and then with the jobs other specs and earlier runs booked for the same person: `bookJob` then silently books with an override and a
 * later reopen answers 409 schedule_conflict (CI run 50015833789, reopen.spec "exactly 3 and exactly 500 characters").
 */
export async function freeWorkingStart(userId: string, minDays: number, maxDays: number): Promise<Date> {
  const rows = await ownerRows<{ s: Date; e: Date }>(
    `SELECT j."scheduledStart" AS s, j."scheduledEnd" AS e FROM jobs j JOIN job_assignments a ON a."jobId" = j.id WHERE a."userId" = $1::uuid AND j."deletedAt" IS NULL AND j.status <> 'CANCELLED' AND j."scheduledEnd" > now()`,
    userId,
  );
  const busy = rows.map((r) => [new Date(r.s).getTime() - 3 * 3_600_000, new Date(r.e).getTime() + 3 * 3_600_000] as const);
  for (let i = 0; i < 2000; i++) {
    const start = workingStart(minDays, maxDays);
    if (!busy.some(([from, to]) => start.getTime() < to && start.getTime() + 2 * 3_600_000 > from)) return start;
  }
  throw new Error(`no free working-hours slot ${minDays} to ${maxDays} days ahead for ${userId}`);
}

/**
 * A start time within the last 6 days (the jobs board shows the last 7) at which `userId` has no active job within 3 hours either side, found
 * with a read as the owner. A reopen puts a finished job back among the person's active jobs, and the database refuses an overlap (409).
 */
export async function freeRecentStart(userId: string): Promise<Date> {
  const busy = (
    await ownerRows<{ s: Date; e: Date }>(
      `SELECT j."scheduledStart" AS s, j."scheduledEnd" AS e FROM jobs j JOIN job_assignments a ON a."jobId" = j.id WHERE a."userId" = $1::uuid AND j."deletedAt" IS NULL AND j.status NOT IN ('DONE', 'PAID', 'CANCELLED')`,
      userId,
    )
  ).map((r) => [new Date(r.s).getTime() - 3 * 3_600_000, new Date(r.e).getTime() + 3 * 3_600_000] as const);
  const midnight = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
  for (let i = 0; i < 500; i++) {
    const start = midnight - randomInt(1, 7) * 86_400_000 + randomInt(0, 21) * 3_600_000 + randomInt(0, 4) * 900_000;
    if (!inWorkingHours(start)) continue;
    if (!busy.some(([from, to]) => start < to && start + 2 * 3_600_000 > from)) return new Date(start);
  }
  throw new Error(`no free slot in the last 6 days for ${userId}`);
}
