/**
 * Regression tests for the Phase 3 security review (SEC-29 to SEC-37), plus the "who may see what" negatives it asked to keep.
 * Source: handoffs/2026-12-15-security-to-qa.md and roles/security/reports/2026-12-15-phase3-review.md.
 *
 * Fixed and merged (PRs #64, #65): SEC-29, 30, 33, 35, 36 are plain tests. SEC-32 (API side) is fixed too: plain tests. The
 * tests assert address null plus site.visible false (200) outside the window and the 7-day bound on the list.
 * Run this file on a fresh database (PGlite keeps prepared statements across files: a second file fails with 42P05).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { QuotesService } from "../../src/quotes/quotes.service.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
let dir: string;
const tokens: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const http = () => request(app.getHttpServer());
const get = (who: string, url: string) => http().get(url).set(as(who));
const post = (who: string, url: string, body: object = {}) => http().post(url).set(as(who)).send(body);
const pathOf = (url: string) => new URL(url, "http://x").pathname;

const P = { customer: id("c9", 1), address: id("ad", 1), price: id("b1", 1) };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
// Same length as the announced PNG, so a refusal cannot be the size check.
const EVIL = Buffer.from("<html><script>alert(1)</script>".padEnd(PNG.length, " "));

let nextDay = 0;
/** A booked job for staff1 on its own day, so jobs never clash. */
async function bookedJob(): Promise<{ jobId: string; startsAt: string }> {
  const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }] }).expect(201);
  const sent = await post("mgrA", `/quotes/${q.body.id}/send`, {}).expect(200);
  await http().post(`/public/quotes/${sent.body.publicToken}/accept`).send({ name: "Teresa Villanueva" }).expect(200);
  const startsAt = new Date(Date.UTC(2027, 0, 4 + nextDay++, 2, 0)).toISOString();
  const b = await post("mgrA", "/bookings", { quoteId: q.body.id, addressId: P.address, serviceId: F.svcRegular, startsAt, crewUserIds: [F.staffA1] }).expect(201);
  return { jobId: b.body.job.id, startsAt };
}

async function readyPhoto(jobId: string): Promise<{ photoId: string; uploadPath: string }> {
  const t = await post("staff1", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: PNG.length }).expect(201);
  const uploadPath = pathOf(t.body.upload.url);
  await http().put(uploadPath).set("content-type", "image/png").send(PNG).expect(204);
  await post("staff1", `/jobs/${jobId}/photos/${t.body.photo.id}/confirm`).expect(200);
  return { photoId: t.body.photo.id, uploadPath };
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "sec-p3-photos-"));
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0", STORAGE_LOCAL_DIR: dir }));
  for (const [who, name] of [["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["staff2", "Sol Staff Two"], ["sub", "Subi Crew"]] as const) {
    const r = await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
    tokens[who] = r.body.accessToken;
  }
  await owner.customer.create({ data: { id: P.customer, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 222 0001" } });
  await owner.address.create({ data: { id: P.address, companyId: F.company, cityId: F.cityA, customerId: P.customer, line1: "12 Mabini St", postcode: "6000", contactName: "Teresa V.", accessNotes: "Gate code 4821" } });
  await owner.priceItem.create({ data: { id: P.price, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", sizeLabel: "2 bedroom", unitPriceMinor: 250_000 } });
  await owner.checklistTemplate.create({ data: { companyId: F.company, serviceId: F.svcRegular, label: "Kitchen", sort: 1, required: true } });
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
  await rm(dir, { recursive: true, force: true });
});

describe("SEC-29: an upload link cannot overwrite a confirmed photo", () => {
  it("SEC-29: a second PUT to the same link after confirm is refused and the bytes are unchanged", async () => {
    const { jobId, photoId, uploadPath } = await bookedJob().then(async (j) => ({ ...j, ...(await readyPhoto(j.jobId)) }));
    const second = await http().put(uploadPath).set("content-type", "image/png").set("content-length", String(EVIL.length)).send(EVIL);
    expect([403, 404, 409, 410], `second PUT answered ${second.status}`).toContain(second.status);
    const link = await get("mgrA", `/jobs/${jobId}/photos/${photoId}/url`).expect(200);
    const dl = await http().get(pathOf(link.body.url)).expect(200);
    expect(Buffer.from(dl.body).equals(PNG)).toBe(true);
  });
});

describe("SEC-30: bad public input is a uniform 404 or 400, never a 500", () => {
  let token: string;
  beforeAll(async () => {
    const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }] }).expect(201);
    token = (await post("mgrA", `/quotes/${q.body.id}/send`, {}).expect(200)).body.publicToken;
  });
  it("SEC-30: GET /public/quotes/%00 is 404", async () => {
    await http().get("/public/quotes/%00").expect(404);
  });
  it("SEC-30: POST accept on /public/quotes/%00 is 404", async () => {
    await http().post("/public/quotes/%00/accept").send({ name: "Eve Mallory" }).expect(404);
  });
  it("SEC-30: a 101-character token looks exactly like an unknown one (404, not 400)", async () => {
    const long = "a".repeat(101);
    const unknown = await http().get(`/public/quotes/${"b".repeat(40)}`).expect(404);
    const r = await http().get(`/public/quotes/${long}`);
    expect(r.status).toBe(404);
    expect(r.body).toEqual(unknown.body);
    await http().post(`/public/quotes/${long}/accept`).send({ name: "Eve Mallory" }).expect(404);
  });
  it("SEC-30: accept with a NUL in the name is 400", async () => {
    await http().post(`/public/quotes/${token}/accept`).send({ name: "Eve\u0000Mallory" }).expect(400);
  });
  it("SEC-30: decline with a NUL in the reason is 400", async () => {
    await http().post(`/public/quotes/${token}/decline`).send({ reason: "no\u0000" }).expect(400);
  });
});

describe("SEC-32: crew lose the customer's address details after the job", () => {
  it("SEC-32: a job finished more than 48 hours ago has no address at all (null, still 200)", async () => {
    const { jobId } = await bookedJob();
    await post("staff1", `/crew/jobs/${jobId}/start`).expect(200);
    const detail = await get("staff1", `/crew/jobs/${jobId}`).expect(200);
    for (const item of detail.body.checklist) await http().patch(`/crew/jobs/${jobId}/checklist/${item.id}`).set(as("staff1")).send({ done: true }).expect(200);
    await post("staff1", `/crew/jobs/${jobId}/finish`).expect(200);
    await owner.$transaction([
      owner.$executeRaw`SET LOCAL session_replication_role = replica`,
      owner.$executeRaw`UPDATE "jobs" SET "scheduledStart" = "scheduledStart" - interval '60 days', "scheduledEnd" = "scheduledEnd" - interval '60 days', "startedAt" = "startedAt" - interval '60 days', "completedAt" = "completedAt" - interval '60 days' WHERE id = ${jobId}::uuid`,
    ]);
    const old = await get("staff1", `/crew/jobs/${jobId}`).expect(200);
    expect(old.body.address).toBeNull();
    expect(old.body.site.visible).toBe(false);
    expect(old.body.site.closesAt).not.toBeNull();
    expect(JSON.stringify(old.body)).not.toContain("4821");
  });
  it("SEC-32: more than 24 hours before the start the address is null (200) in the detail and in the list; inside the window it shows", async () => {
    const { jobId, startsAt } = await bookedJob();
    const far = await get("staff1", `/crew/jobs/${jobId}`).expect(200);
    expect(far.body.address).toBeNull();
    expect(far.body.site).toEqual({ visible: false, opensAt: new Date(new Date(startsAt).getTime() - 24 * 3_600_000).toISOString(), closesAt: null });
    expect(far.body.checklist.length).toBeGreaterThan(0); // the rest of the job is still readable
    const from = new Date(Date.parse(startsAt) - 3_600_000).toISOString();
    const list = await get("staff1", `/crew/jobs?from=${encodeURIComponent(from)}&to=${encodeURIComponent(new Date(Date.parse(startsAt) + 3_600_000).toISOString())}`).expect(200);
    expect(list.body.find((j: { id: string }) => j.id === jobId)).toMatchObject({ address: null, site: { visible: false } });
    await owner.$transaction([
      owner.$executeRaw`SET LOCAL session_replication_role = replica`,
      owner.$executeRaw`UPDATE "jobs" SET "scheduledStart" = now() + interval '2 hours', "scheduledEnd" = now() + interval '4 hours' WHERE id = ${jobId}::uuid`,
    ]);
    const near = await get("staff1", `/crew/jobs/${jobId}`).expect(200);
    expect(near.body.site.visible).toBe(true);
    expect(near.body.address).toMatchObject({ line1: expect.any(String) });
    const sub = await get("sub", `/crew/jobs/${jobId}`);
    expect(sub.status).toBe(404); // not assigned: still a 404, hidden address is not the same as a hidden job
  });
  it("SEC-32: a crew list starting more than 7 days back is 422", async () => {
    const from = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const to = new Date(Date.now() - 19 * 86_400_000).toISOString();
    await get("staff1", `/crew/jobs?from=${from}&to=${to}`).expect(422);
  });
});

describe("SEC-33: abandoned PENDING photos do not block new ones", () => {
  it("SEC-33: 39 announced but unconfirmed photos older than 1 hour do not block a new announce", async () => {
    const { jobId } = await bookedJob();
    await readyPhoto(jobId); // one READY photo
    for (let i = 0; i < 39; i++) await post("staff1", `/jobs/${jobId}/photos`, { kind: "AFTER", mimeType: "image/png", sizeBytes: PNG.length }).expect(201);
    await owner.$transaction([
      owner.$executeRaw`SET LOCAL session_replication_role = replica`,
      owner.$executeRaw`UPDATE "job_photos" SET "createdAt" = now() - interval '2 hours' WHERE "jobId" = ${jobId}::uuid AND status::text = 'PENDING'`,
    ]);
    await post("staff1", `/jobs/${jobId}/photos`, { kind: "AFTER", mimeType: "image/png", sizeBytes: PNG.length }).expect(201);
  });
});

describe("SEC-34: concurrent assignment of one person", () => {
  it.todo("SEC-34: two sessions assigning one person to overlapping jobs (one with an override) cannot both commit. Needs REAL Postgres (PGlite serialises connections). The db role added a two-session check in prisma/verify.ts (PR #65); an API-level version belongs in the CI integration job.");
});

describe("SEC-35: reopen needs a reason and keeps the on-site time in the audit", () => {
  async function finishedJob() {
    const { jobId } = await bookedJob();
    await post("staff1", `/crew/jobs/${jobId}/start`).expect(200);
    const detail = await get("staff1", `/crew/jobs/${jobId}`).expect(200);
    for (const item of detail.body.checklist) await http().patch(`/crew/jobs/${jobId}/checklist/${item.id}`).set(as("staff1")).send({ done: true }).expect(200);
    await post("staff1", `/crew/jobs/${jobId}/finish`).expect(200);
    return jobId;
  }
  it("SEC-35: reopen without a reason is 400", async () => {
    const jobId = await finishedJob();
    await post("mgrA", `/jobs/${jobId}/reopen`).expect(400);
  });
  it("SEC-35: reopen with a reason writes it, and the old finish time and on-site minutes, to the audit row", async () => {
    const jobId = await finishedJob();
    await post("mgrA", `/jobs/${jobId}/reopen`, { reason: "Customer says the bathroom was missed" }).expect(200);
    const rows = await owner.$queryRaw<Array<{ reason: string | null; before: { onSiteMinutes?: number | null; completedAt?: string | null } | null }>>`SELECT "reason", "before" FROM audit_logs WHERE "companyId" = ${F.company}::uuid AND "entityId" = ${jobId} AND "after"->>'status' = 'IN_PROGRESS' AND "before"->>'status' = 'DONE' ORDER BY "createdAt" DESC LIMIT 1`;
    expect(rows[0]?.reason).toBe("Customer says the bathroom was missed");
    // the database clears completedAt and onSiteMinutes on reopen: the audit row must keep them (the pay basis)
    expect(rows[0]?.before).toMatchObject({ completedAt: expect.any(String) });
    expect(rows[0]?.before).toHaveProperty("onSiteMinutes");
  });
});

describe("SEC-36: the quote expiry sweep audits every quote it expires", () => {
  it("SEC-36: 600 expired quotes in one sweep produce 600 audit rows", async () => {
    const before = await owner.auditLog.count({ where: { companyId: F.company, entity: "quote" } });
    await owner.$transaction([
      owner.$executeRaw`SET LOCAL session_replication_role = replica`,
      owner.$executeRaw`INSERT INTO "quotes" ("id","companyId","cityId","customerId","status","lines","publicToken","subtotalMinor","taxMinor","totalMinor","sentAt","validUntil","updatedAt")
        SELECT gen_random_uuid(), ${F.company}::uuid, ${F.cityA}::uuid, ${P.customer}::uuid, 'SENT', '[]'::jsonb, 'sec36-' || g::text || '-' || md5(random()::text), 0, 0, 0, now() - interval '3 days', now() - interval '2 days', now()
        FROM generate_series(1, 600) g`,
    ]);
    const expired = await app.get(QuotesService).expireDue(F.company, new Date());
    expect(expired).toBeGreaterThanOrEqual(600);
    const after = await owner.auditLog.count({ where: { companyId: F.company, entity: "quote" } });
    expect(after - before).toBeGreaterThanOrEqual(600);
  });
});

describe("kept: who may see what (security review section 4)", () => {
  let jobId: string;
  beforeAll(async () => {
    jobId = (await bookedJob()).jobId;
  });
  it("another crew member and another city get 404 on a job, its photos and its booking", async () => {
    await get("staff2", `/crew/jobs/${jobId}`).expect(404);
    await get("mgrB", `/jobs/${jobId}`).expect(404);
    await get("mgrB", `/jobs/${jobId}/photos`).expect(404);
    await post("staff2", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: 10 }).expect(404);
  });
  it("the subcontractor gets 403 on jobs, quotes and the schedule", async () => {
    await get("sub", "/jobs").expect(403);
    await get("sub", "/quotes").expect(403);
    await get("sub", "/schedule/check?userId=" + F.staffA1 + "&start=2027-02-01T02:00:00.000Z&end=2027-02-01T04:00:00.000Z").expect(403);
    await get("sub", "/schedule/crew-suggestions?cityId=" + F.cityA + "&start=2027-02-01T02:00:00.000Z&end=2027-02-01T04:00:00.000Z").expect(403);
  });
  it("a crew response never contains price, payout, customer or another crew member (asserted on the serialised body)", async () => {
    const text = JSON.stringify((await get("staff1", `/crew/jobs/${jobId}`).expect(200)).body) + JSON.stringify((await get("staff1", "/crew/jobs/today").expect(200)).body);
    for (const leak of ["Villanueva", "0917 222", "unitPriceMinor", "totalMinor", "subtotal", "payout", "payRate", "quoteId", "customerId", "assignees", "Sol Staff", "Manager A", "invoice"]) expect(text, leak).not.toContain(leak);
  });
  it("a strict extra field on a body is 400", async () => {
    await http().put(`/crew/jobs/${jobId}/notes`).set(as("staff1")).send({ notes: "ok", status: "DONE" }).expect(400);
    await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }], totalMinor: 1 }).expect(400);
  });
});
