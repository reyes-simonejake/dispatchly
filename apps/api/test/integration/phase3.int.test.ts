/**
 * Phase 3 through the real HTTP app and the real migrations: quote to booking to job to photos, the double-booking guard and its audited
 * override, the job state machine, and who may see what (staff, subcontractor, other city).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QuotesService } from "../../src/quotes/quotes.service.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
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

async function signIn(who: string, name: string) {
  const r = await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
  tokens[who] = r.body.accessToken;
}

const P = { customer: id("c9", 1), address: id("ad", 1), lead: id("1e", 1), price: id("b1", 1), customerB: id("c9", 2) };
// Next Monday 10:00-12:00 Manila (all-day working hours on the fixtures). Never a fixed date: the crew list only reaches CREW_LOOKBACK_DAYS back.
const MONDAY = Date.now() + (((8 - new Date().getUTCDay()) % 7) || 7) * 86_400_000;
const day = (n: number) => new Date(MONDAY + n * 86_400_000).toISOString().slice(0, 10);
const D1 = day(0);
const D2 = day(1);
const D3 = day(2);
const START = `${D1}T02:00:00.000Z`;
const END = `${D1}T04:00:00.000Z`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

async function acceptedQuote(customerId = P.customer, leadId: string | undefined = P.lead): Promise<string> {
  const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId, ...(leadId ? { leadId } : {}), lines: [{ priceItemId: P.price, qty: 2 }] }).expect(201);
  const sent = await post("mgrA", `/quotes/${q.body.id}/send`, {}).expect(200);
  await http().post(`/public/quotes/${sent.body.publicToken}/accept`).send({ name: "Teresa Villanueva" }).expect(200);
  return q.body.id;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "p3-photos-"));
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0", STORAGE_LOCAL_DIR: dir }));
  for (const [who, name] of [["admin", "Ana Admin"], ["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["staff2", "Sol Staff Two"], ["sub", "Subi Crew"]] as const) await signIn(who, name);
  await owner.customer.create({ data: { id: P.customer, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 222 0001" } });
  await owner.customer.create({ data: { id: P.customerB, companyId: F.company, cityId: F.cityB, name: "Bea Bautista", phone: "0917 222 0002" } });
  await owner.address.create({ data: { id: P.address, companyId: F.company, cityId: F.cityA, customerId: P.customer, line1: "12 Mabini St", postcode: "6000", contactName: "Teresa" } });
  await owner.lead.create({ data: { id: P.lead, companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, channel: "DIRECT", name: "Teresa Villanueva", phone: "0917 222 0001", customerId: P.customer, status: "ASSIGNED", assigneeId: F.staffA1 } });
  await owner.priceItem.create({ data: { id: P.price, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", sizeLabel: "2 bedroom", unitPriceMinor: 250_000 } });
  await owner.checklistTemplate.createMany({
    data: [
      { companyId: F.company, serviceId: F.svcRegular, label: "Kitchen", sort: 1, required: true },
      { companyId: F.company, serviceId: F.svcRegular, label: "Bathrooms", sort: 2, required: true },
      { companyId: F.company, serviceId: F.svcRegular, label: "Photos", sort: 3, required: false },
    ],
  });
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
  await rm(dir, { recursive: true, force: true });
});

let quoteId: string;
let token: string;
let jobId: string;

describe("quotes", () => {
  it("computes 12% VAT from the price list, ignoring any client price", async () => {
    const r = await post("staff1", "/quotes", { cityId: F.cityA, customerId: P.customer, leadId: P.lead, lines: [{ priceItemId: P.price, qty: 2 }] }).expect(201);
    quoteId = r.body.id;
    expect(r.body).toMatchObject({ status: "DRAFT", subtotalMinor: 500_000, taxMinor: 60_000, totalMinor: 560_000, publicToken: null });
  });
  it("staff may not discount or use custom lines; managers may", async () => {
    await post("staff1", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }], discountMinor: 100 }).expect(403);
    await post("staff1", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ description: "Special", unitPriceMinor: 1000, qty: 1 }] }).expect(403);
    await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }], discountMinor: 50_000, discountReason: "Repeat customer" }).expect(201);
  });
  it("manager B cannot create or read in city A; a subcontractor has no quotes", async () => {
    await post("mgrB", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }] }).expect(403);
    await get("mgrB", `/quotes/${quoteId}`).expect(404);
    await get("sub", "/quotes").expect(403);
  });
  it("send freezes it, issues the token, moves the lead to QUOTED", async () => {
    const r = await post("staff1", `/quotes/${quoteId}/send`, { validDays: 7 }).expect(200);
    token = r.body.publicToken;
    expect(r.body.status).toBe("SENT");
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect((await owner.lead.findUnique({ where: { id: P.lead } }))?.status).toBe("QUOTED");
    await post("staff1", `/quotes/${quoteId}/send`, {}).expect(409);
  });
  it("public page: no ids, no contact details, no token echo", async () => {
    const r = await http().get(`/public/quotes/${token}`).expect(200);
    const text = JSON.stringify(r.body);
    expect(r.body).toMatchObject({ status: "SENT", customerFirstName: "Teresa", canRespond: true, totalMinor: 560_000 });
    for (const secret of [quoteId, P.customer, F.company, F.cityA, token, "Villanueva", "0917 222"]) expect(text, secret).not.toContain(secret);
    await http().get(`/public/quotes/${"x".repeat(40)}`).expect(404);
    await http().get("/public/quotes/short").expect(404);
    await http().get(`/public/quotes/${"x".repeat(300)}`).expect(404); // SEC-30: too long is the same 404, not a 400
    await http().get(`/public/quotes/${token}%00`).expect(404); // SEC-30: a NUL is just an unknown token, not a 500
    await http().post(`/public/quotes/${"a".repeat(30)}%00/accept`).send({ name: "Teresa Villanueva" }).expect(404);
  });
  it("a NUL in the typed name or the reason is a 400, not a 500 (SEC-30)", async () => {
    expect((await http().post(`/public/quotes/${token}/accept`).send({ name: "Teresa\u0000Villanueva" }).expect(400)).body.code).toBe("validation_failed");
    await http().post(`/public/quotes/${token}/decline`).send({ reason: "too\u0000much" }).expect(400);
  });
  it("accepting needs a name; then it is final", async () => {
    await http().post(`/public/quotes/${token}/accept`).send({ name: "T" }).expect(400);
    const ok = await http().post(`/public/quotes/${token}/accept`).send({ name: "Teresa Villanueva" }).expect(200);
    expect(ok.body.status).toBe("ACCEPTED");
    await http().post(`/public/quotes/${token}/decline`).send({}).expect(409);
  });
  it("an expired quote cannot be accepted and the sweep marks it EXPIRED", async () => {
    const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }] }).expect(201);
    const sent = await post("mgrA", `/quotes/${q.body.id}/send`, { validDays: 1 }).expect(200);
    await owner.$executeRaw`UPDATE "quotes" SET "sentAt" = now() - interval '2 hours', "validUntil" = now() - interval '1 hour' WHERE id = ${q.body.id}::uuid`;
    await http().post(`/public/quotes/${sent.body.publicToken}/accept`).send({ name: "Too Late" }).expect(409);
    const page = await http().get(`/public/quotes/${sent.body.publicToken}`).expect(200);
    expect(page.body).toMatchObject({ status: "EXPIRED", canRespond: false });
  });
  it("the sweep expires due quotes and audits exactly the ones it changed (SEC-36)", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }] }).expect(201);
      await post("mgrA", `/quotes/${q.body.id}/send`, { validDays: 1 }).expect(200);
      ids.push(q.body.id);
    }
    await owner.$executeRaw`UPDATE "quotes" SET "sentAt" = now() - interval '2 hours', "validUntil" = now() - interval '1 hour' WHERE id = ANY(${ids}::uuid[])`;
    const sweep = app.get(QuotesService);
    const n = await sweep.expireDue(F.company);
    expect(n).toBeGreaterThanOrEqual(2);
    const states = await owner.quote.findMany({ where: { id: { in: ids } }, select: { status: true } });
    expect(states.every((q) => q.status === "EXPIRED")).toBe(true);
    const audited = await owner.auditLog.findMany({ where: { entity: "quote", entityId: { in: ids }, after: { path: ["status"], equals: "EXPIRED" } } });
    expect(audited).toHaveLength(2);
    expect(await sweep.expireDue(F.company)).toBe(0); // idempotent
  });
});

describe("booking and the schedule guard", () => {
  it("needs an accepted quote", async () => {
    const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 1 }] }).expect(201);
    const r = await post("mgrA", "/bookings", { quoteId: q.body.id, addressId: P.address, startsAt: START }).expect(409);
    expect(r.body.code).toBe("quote_not_accepted");
  });
  it("only managers book; manager B cannot book city A", async () => {
    await post("staff1", "/bookings", { quoteId, addressId: P.address, startsAt: START }).expect(403);
    await post("mgrB", "/bookings", { quoteId, addressId: P.address, startsAt: START }).expect(404);
  });
  it("books: job SCHEDULED with the checklist copied, crew assigned, lead BOOKED", async () => {
    const r = await post("mgrA", "/bookings", { quoteId, addressId: P.address, startsAt: START, crewUserIds: [F.staffA1] }).expect(201);
    expect(r.body).toMatchObject({ status: "CONFIRMED", warnings: [] });
    jobId = r.body.job.id;
    expect(r.body.job).toMatchObject({ status: "SCHEDULED" });
    expect(r.body.job.checklist.map((c: { label: string }) => c.label)).toEqual(["Kitchen", "Bathrooms", "Photos"]);
    expect(r.body.job.assignees.map((a: { userId: string }) => a.userId)).toEqual([F.staffA1]);
    expect((await owner.lead.findUnique({ where: { id: P.lead } }))?.status).toBe("BOOKED");
    const again = await post("mgrA", "/bookings", { quoteId, addressId: P.address, startsAt: START }).expect(409);
    expect(again.body.code).toBe("booking_exists");
  });
  it("double-booking is a 409 schedule_conflict with the reason and the clash", async () => {
    const q2 = await acceptedQuote(P.customer, undefined);
    const r = await post("mgrA", "/bookings", { quoteId: q2, addressId: P.address, serviceId: F.svcRegular, startsAt: `${D1}T03:00:00.000Z`, crewUserIds: [F.staffA1] }).expect(409);
    expect(r.body).toMatchObject({ code: "schedule_conflict", overrideAllowed: true });
    expect(r.body.conflicts[0]).toMatchObject({ userId: F.staffA1, kind: "DOUBLE_BOOKED", refId: jobId });
    expect(await owner.booking.count({ where: { quoteId: q2 } })).toBe(0); // all or nothing
  });
  it("the travel buffer counts: starting right at the end is refused, after the buffer is fine", async () => {
    const q = await acceptedQuote(P.customer, undefined);
    await post("mgrA", "/bookings", { quoteId: q, addressId: P.address, serviceId: F.svcRegular, startsAt: END, crewUserIds: [F.staffA1] }).expect(409);
    await post("mgrA", "/bookings", { quoteId: q, addressId: P.address, serviceId: F.svcRegular, startsAt: `${D1}T06:00:00.000Z`, crewUserIds: [F.staffA1] }).expect(201);
  });
  it("override needs a reason (min 5), then books the same request and is audited", async () => {
    const q = await acceptedQuote(P.customer, undefined);
    const body = { quoteId: q, addressId: P.address, serviceId: F.svcRegular, startsAt: `${D1}T03:00:00.000Z`, crewUserIds: [F.staffA1] };
    await post("mgrA", "/bookings", { ...body, override: { reason: "no" } }).expect(400);
    const ok = await post("mgrA", "/bookings", { ...body, override: { reason: "Customer is a VIP, overlap is fine" } }).expect(201);
    expect(ok.body.job.assignees).toHaveLength(1);
    const rows = await owner.$queryRaw<Array<{ action: string; n: bigint }>>`SELECT action::text, count(*) AS n FROM audit_logs WHERE "companyId" = ${F.company}::uuid AND action::text = 'OVERRIDE' GROUP BY action`;
    expect(Number(rows[0]?.n ?? 0)).toBeGreaterThanOrEqual(1);
    expect(await owner.scheduleOverride.count({ where: { companyId: F.company } })).toBeGreaterThanOrEqual(1);
  });
  it("outside the service area is a 422 unless allowed", async () => {
    await owner.serviceArea.create({ data: { companyId: F.company, cityId: F.cityA, code: "6000", label: "Fixture zone", active: true } });
    const q = await acceptedQuote(P.customer, undefined);
    const far = { line1: "1 Far Rd", postcode: "9999" };
    const r = await post("mgrA", "/bookings", { quoteId: q, address: far, serviceId: F.svcRegular, startsAt: `${D2}T02:00:00.000Z` }).expect(422);
    expect(r.body.code).toBe("outside_service_area");
    const ok = await post("mgrA", "/bookings", { quoteId: q, address: far, serviceId: F.svcRegular, startsAt: `${D2}T02:00:00.000Z`, allowOutsideArea: true }).expect(201);
    expect(ok.body.warnings.length).toBe(1);
  });
  it("GET /schedule/check agrees with the guard and is manager-only", async () => {
    const r = await get("mgrA", `/schedule/check?cityId=${F.cityA}&userIds=${F.staffA1},${F.staffA2}&startsAt=${encodeURIComponent(`${D1}T03:00:00.000Z`)}&endsAt=${encodeURIComponent(`${D1}T05:00:00.000Z`)}`).expect(200);
    expect(r.body.free).toEqual([F.staffA2]);
    expect(new Set(r.body.conflicts.map((c: { userId: string; kind: string }) => `${c.userId}:${c.kind}`))).toEqual(new Set([`${F.staffA1}:DOUBLE_BOOKED`]));
    await get("staff1", `/schedule/check?cityId=${F.cityA}&userIds=${F.staffA1}&startsAt=${START}&endsAt=${END}`).expect(403);
  });
  it("crew suggestions rank the free person first, with an explanation", async () => {
    const r = await get("mgrA", `/schedule/crew-suggestions?cityId=${F.cityA}&serviceId=${F.svcRegular}&startsAt=${encodeURIComponent(`${D1}T03:00:00.000Z`)}&endsAt=${encodeURIComponent(`${D1}T05:00:00.000Z`)}`).expect(200);
    const list = r.body;
    expect(list[0].isFree).toBe(true);
    expect(typeof list[0].explanation).toBe("string");
    const busy = list.find((s: { userId: string }) => s.userId === F.staffA1);
    expect(busy.isFree).toBe(false);
  });
});

describe("job state machine and crew", () => {
  it("is visible to its crew only: other staff 404, subcontractor sees none, manager B 404", async () => {
    await get("staff2", `/crew/jobs/${jobId}`).expect(404);
    await get("mgrB", `/jobs/${jobId}`).expect(404);
    const mine = await get("staff1", `/crew/jobs?from=${D1}T00:00:00.000Z&to=${D2}T00:00:00.000Z`).expect(200);
    expect(mine.body.map((j: { id: string }) => j.id)).toContain(jobId);
    const none = await get("sub", `/crew/jobs?from=${D1}T00:00:00.000Z&to=${D2}T00:00:00.000Z`).expect(200);
    expect(none.body).toEqual([]);
  });
  it("crew view carries no pricing, customer or other crew", async () => {
    const r = await get("staff1", `/crew/jobs/${jobId}`).expect(200);
    const text = JSON.stringify(r.body);
    for (const leak of ["Villanueva", "0917 222", "unitPriceMinor", "totalMinor", "quoteId", "customerId", "assignees", "Sol Staff"]) expect(text, leak).not.toContain(leak);
  });
  it("cannot finish before starting, nor with the required checklist open", async () => {
    expect((await post("staff1", `/crew/jobs/${jobId}/finish`).expect(409)).body.code).toBe("job_invalid_transition");
    await post("staff1", `/crew/jobs/${jobId}/start`).expect(200);
    expect((await post("staff1", `/crew/jobs/${jobId}/finish`).expect(409)).body.code).toBe("job_checklist_incomplete");
  });
  it("ticks the checklist, then finishes; on-site minutes are stamped by the database", async () => {
    const detail = await get("staff1", `/crew/jobs/${jobId}`).expect(200);
    for (const item of detail.body.checklist) {
      await http().patch(`/crew/jobs/${jobId}/checklist/${item.id}`).set(as("staff1")).send({ done: true }).expect(200);
    }
    const done = await post("staff1", `/crew/jobs/${jobId}/finish`).expect(200);
    expect(done.body.status).toBe("DONE");
    const row = await owner.job.findUnique({ where: { id: jobId } });
    expect(row?.completedAt).not.toBeNull();
    expect(row?.onSiteMinutes).not.toBeNull();
  });
  it("crew cannot reopen or cancel; a manager reopens; history is kept", async () => {
    const before = await owner.job.findUnique({ where: { id: jobId } });
    await post("staff1", `/jobs/${jobId}/reopen`, { reason: "Missed a room" }).expect(403);
    await post("staff1", `/jobs/${jobId}/cancel`, { reason: "nope" }).expect(403);
    expect((await post("mgrA", `/jobs/${jobId}/reopen`).expect(400)).body.code).toBe("validation_failed"); // SEC-35: a reason is required
    // The crew has an overlapping, overridden booking on this day (booked above), so the reopen clashes: 409 until a manager gives a reason.
    expect((await post("mgrA", `/jobs/${jobId}/reopen`, { reason: "Customer reported a missed room" }).expect(409)).body.code).toBe("schedule_conflict");
    await post("mgrA", `/jobs/${jobId}/reopen`, { reason: "Customer reported a missed room", override: { reason: "Crew is on site anyway" } }).expect(200);
    const row = await owner.auditLog.findFirst({ where: { entity: "job", entityId: jobId, reason: "Customer reported a missed room" } });
    expect(row?.before).toMatchObject({ status: "DONE", completedAt: before?.completedAt?.toISOString(), onSiteMinutes: before?.onSiteMinutes });
    const detail = await get("mgrA", `/jobs/${jobId}`).expect(200);
    expect(detail.body.status).toBe("IN_PROGRESS");
    expect(detail.body.events.map((h: { to: string }) => h.to)).toEqual(expect.arrayContaining(["IN_PROGRESS", "DONE"]));
  });
  it("manager transition skipping a step is refused; cancel works and is final", async () => {
    const q = await acceptedQuote(P.customer, undefined);
    const b = await post("mgrA", "/bookings", { quoteId: q, addressId: P.address, serviceId: F.svcRegular, startsAt: `${D3}T02:00:00.000Z` }).expect(201);
    const jid = b.body.job.id;
    expect((await post("mgrA", `/jobs/${jid}/transition`, { to: "DONE" }).expect(409)).body.code).toBe("job_invalid_transition");
    await post("mgrA", `/jobs/${jid}/cancel`, { reason: "Customer moved house" }).expect(200);
    expect((await post("mgrA", `/jobs/${jid}/transition`, { to: "IN_PROGRESS" }).expect(409)).body.code).toBe("job_closed");
  });
  it("the database refuses a job inserted straight into DONE, even for the owner API path", async () => {
    await expect(owner.job.create({ data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, customerId: P.customer, addressId: P.address, bookingId: (await owner.booking.findFirstOrThrow({ where: { companyId: F.company } })).id, status: "DONE", scheduledStart: new Date(START), scheduledEnd: new Date(END) } })).rejects.toBeTruthy();
  });
});

describe("photos", () => {
  let photoId: string;
  let uploadUrl: string;
  it("announce rejects a bad type and size before anything is stored", async () => {
    expect((await post("staff1", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/svg+xml", sizeBytes: 100 }).expect(400)).status).toBe(400);
    await post("staff1", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: 99_999_999 }).expect(400);
    await post("staff1", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/png", key: "jobs/x/y.png", sizeBytes: 10 }).expect(400); // a client key is never accepted
  });
  it("other crew and other cities get no ticket", async () => {
    await post("staff2", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: PNG.length }).expect(404);
    await post("sub", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: PNG.length }).expect(404);
    await post("mgrB", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: PNG.length }).expect(404);
  });
  it("issues a one-key, 5-minute ticket, takes the bytes, confirms, then downloads", async () => {
    const t = await post("staff1", `/jobs/${jobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: PNG.length }).expect(201);
    photoId = t.body.photo.id;
    uploadUrl = t.body.upload.url;
    expect(JSON.stringify(t.body)).not.toContain(`jobs/${F.company}`); // no storage key in the response
    expect(new Date(t.body.upload.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 2000);
    await post("staff1", `/jobs/${jobId}/photos/${photoId}/confirm`).expect(409); // nothing uploaded yet
    const path = new URL(uploadUrl, "http://x").pathname;
    await http().put(path).set("content-type", "image/jpeg").send(PNG).expect(415);
    await http().put(path).set("content-type", "image/png").send(PNG).expect(204);
    const ok = await post("staff1", `/jobs/${jobId}/photos/${photoId}/confirm`).expect(200);
    expect(ok.body.status).toBe("READY");
    // SEC-29: the same ticket cannot replace the checked bytes.
    const again = await http().put(path).set("content-type", "image/png").send(Buffer.from("<html><script>alert(1)</script></html>")).expect(409);
    expect(again.body.code).toBe("photo_already_uploaded");
    const u = await get("mgrA", `/jobs/${jobId}/photos/${photoId}/url`).expect(200);
    const dl = await http().get(new URL(u.body.url, "http://x").pathname).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(dl.headers["content-type"]).toBe("image/png");
    expect(Buffer.compare(dl.body as Buffer, PNG)).toBe(0);
    await get("staff2", `/jobs/${jobId}/photos/${photoId}/url`).expect(404);
    await get("mgrB", `/jobs/${jobId}/photos/${photoId}/url`).expect(404);
  });
  it("a tampered or expired link is refused", async () => {
    const path = new URL(uploadUrl, "http://x").pathname;
    await http().put(`${path}x`).set("content-type", "image/png").send(PNG).expect(404);
    await http().get("/storage/local/not.a-token").expect(404);
  });
  it("a file that is not what was announced is discarded", async () => {
    const t = await post("staff1", `/jobs/${jobId}/photos`, { kind: "AFTER", mimeType: "image/png", sizeBytes: 20 }).expect(201);
    await http().put(new URL(t.body.upload.url, "http://x").pathname).set("content-type", "image/png").send(Buffer.from("<script>alert(1)</script>")).expect((r) => expect([204, 413]).toContain(r.status));
    const r = await post("staff1", `/jobs/${jobId}/photos/${t.body.photo.id}/confirm`);
    expect([409, 422]).toContain(r.status);
  });
});
