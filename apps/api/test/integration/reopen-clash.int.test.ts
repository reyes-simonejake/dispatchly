/**
 * POST /jobs/:id/reopen and the schedule guard: a clash is a 409 `schedule_conflict`, a manager may override with a reason, a SCHEDULED job is
 * never "reopened" (that used to start it), crew are refused, and another city sees nothing. Real HTTP app and migrations.
 */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
const tokens: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const http = () => request(app.getHttpServer());
const get = (who: string, url: string) => http().get(url).set(as(who));
const post = (who: string, url: string, body: object = {}) => http().post(url).set(as(who)).send(body);

async function signIn(who: string, name: string) {
  const r = await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
  tokens[who] = r.body.accessToken;
}

const P = { customer: id("c9", 1), addr: id("ad", 1), regular: id("b1", 1) };
const DAY = "2026-12-28";
const SLOT = `${DAY}T02:00:00.000Z`;

async function booked(startsAt: string, crew: string[], override?: { reason: string }): Promise<string> {
  const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.regular, qty: 1 }] }).expect(201);
  const sent = await post("mgrA", `/quotes/${q.body.id}/send`, {}).expect(200);
  await http().post(`/public/quotes/${sent.body.publicToken}/accept`).send({ name: "Teresa Villanueva" }).expect(200);
  const r = await post("mgrA", "/bookings", { quoteId: q.body.id, addressId: P.addr, startsAt, crewUserIds: crew, ...(override ? { override } : {}) }).expect(201);
  return r.body.job.id;
}

/** Start, tick every checklist item and finish as the crew member, so the job is DONE. */
async function finish(jobId: string, who: string) {
  await post(who, `/crew/jobs/${jobId}/start`).expect(200);
  const detail = await get(who, `/crew/jobs/${jobId}`).expect(200);
  for (const item of detail.body.checklist) await http().patch(`/crew/jobs/${jobId}/checklist/${item.id}`).set(as(who)).send({ done: true }).expect(200);
  await post(who, `/crew/jobs/${jobId}/finish`).expect(200);
}

let clashJob: string; // DONE, and another job overlaps its crew (booked with an override)
let otherJob: string;

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  for (const [who, name] of [["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["staff2", "Sol Staff Two"]] as const) await signIn(who, name);
  await owner.customer.create({ data: { id: P.customer, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 222 0001" } });
  await owner.address.create({ data: { id: P.addr, companyId: F.company, cityId: F.cityA, customerId: P.customer, label: "Home", line1: "12 Mabini St", postcode: "6000" } });
  await owner.priceItem.create({ data: { id: P.regular, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", sizeLabel: "2 bedroom", unitPriceMinor: 250_000 } });
  await owner.checklistTemplate.createMany({ data: [{ companyId: F.company, serviceId: F.svcRegular, label: "Kitchen", sort: 1, required: true }] });
  clashJob = await booked(SLOT, [F.staffA1]);
  otherJob = await booked(`${DAY}T03:00:00.000Z`, [F.staffA1], { reason: "Same customer, two visits back to back" });
  await finish(clashJob, "staff1");
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("POST /jobs/:id/reopen with a schedule clash", () => {
  it("is a 409 schedule_conflict that names the clashing job, and nothing changes", async () => {
    const r = await post("mgrA", `/jobs/${clashJob}/reopen`, { reason: "Customer reported a missed room" }).expect(409);
    expect(r.body).toMatchObject({ code: "schedule_conflict", overrideAllowed: true });
    expect(r.body.conflicts[0]).toMatchObject({ userId: F.staffA1, kind: "DOUBLE_BOOKED", refId: otherJob });
    expect((await get("mgrA", `/jobs/${clashJob}`).expect(200)).body.status).toBe("DONE");
    expect(await owner.auditLog.count({ where: { entity: "job", entityId: clashJob, reason: "Customer reported a missed room" } })).toBe(0);
  });
  it("an override without a usable reason is refused (400 validation_failed, like booking) and nothing changes", async () => {
    for (const override of [{}, { reason: "" }, { reason: "no" }, { reason: "bad\u0000text" }, { reason: "x".repeat(501) }, { reason: "ok enough", extra: 1 }]) {
      const r = await post("mgrA", `/jobs/${clashJob}/reopen`, { reason: "Customer reported a missed room", override }).expect(400);
      expect(r.body.code).toBe("validation_failed");
    }
    expect((await get("mgrA", `/jobs/${clashJob}`).expect(200)).body.status).toBe("DONE");
  });
  it("a reopen reason is still required when overriding", async () => {
    expect((await post("mgrA", `/jobs/${clashJob}/reopen`, { override: { reason: "Same customer, back to back" } }).expect(400)).body.code).toBe("validation_failed");
  });
  it("crew cannot reopen or override (403), and the override never reaches the database", async () => {
    await post("staff1", `/jobs/${clashJob}/reopen`, { reason: "Missed a room", override: { reason: "I am sure about this" } }).expect(403);
    expect((await get("mgrA", `/jobs/${clashJob}`).expect(200)).body.status).toBe("DONE");
  });
  it("another city's manager gets a 404 and cannot override", async () => {
    await post("mgrB", `/jobs/${clashJob}/reopen`, { reason: "Missed a room", override: { reason: "Not my city but trying" } }).expect(404);
    expect((await get("mgrA", `/jobs/${clashJob}`).expect(200)).body.status).toBe("DONE");
  });
  it("a manager overrides with a reason: reopened, audited as OVERRIDE with both reasons, override row recorded", async () => {
    const before = await owner.job.findUniqueOrThrow({ where: { id: clashJob } });
    const overrides = await owner.scheduleOverride.count({ where: { jobId: clashJob } });
    const r = await post("mgrA", `/jobs/${clashJob}/reopen`, { reason: "Customer reported a missed room", override: { reason: "Crew is next door, the later visit can wait" } }).expect(200);
    expect(r.body.status).toBe("IN_PROGRESS");
    const row = await owner.auditLog.findFirstOrThrow({ where: { entity: "job", entityId: clashJob, action: "OVERRIDE" } });
    expect(row.reason).toBe("Customer reported a missed room");
    expect(row.before).toMatchObject({ status: "DONE", completedAt: before.completedAt?.toISOString(), onSiteMinutes: before.onSiteMinutes });
    expect(row.after).toMatchObject({ status: "IN_PROGRESS", overridden: true, overrideReason: "Crew is next door, the later visit can wait" });
    expect(await owner.scheduleOverride.count({ where: { jobId: clashJob } })).toBe(overrides + 1);
    expect(await owner.scheduleOverride.count({ where: { jobId: clashJob, reason: "Crew is next door, the later visit can wait" } })).toBe(1);
  });
});

describe("POST /jobs/:id/reopen on a job that is not DONE", () => {
  it("a SCHEDULED job is a 409 job_invalid_transition and is NOT started", async () => {
    const jid = await booked(`${DAY}T08:00:00.000Z`, [F.staffA2]);
    const r = await post("mgrA", `/jobs/${jid}/reopen`, { reason: "Trying to reopen" }).expect(409);
    expect(r.body.code).toBe("job_invalid_transition");
    expect((await owner.job.findUniqueOrThrow({ where: { id: jid } })).status).toBe("SCHEDULED");
    expect(await owner.auditLog.count({ where: { entity: "job", entityId: jid, reason: "Trying to reopen" } })).toBe(0);
    await post("mgrA", `/jobs/${jid}/reopen`, { reason: "Trying to reopen", override: { reason: "Please just do it" } }).expect(409);
    await post("staff1", `/jobs/${jid}/reopen`, { reason: "Trying to reopen" }).expect(403);
  });
  it("an IN_PROGRESS job is a 409 too, and a cancelled one is job_closed", async () => {
    expect((await post("mgrA", `/jobs/${clashJob}/reopen`, { reason: "Already open again" }).expect(409)).body.code).toBe("job_invalid_transition");
    const jid = await booked(`2026-12-29T08:00:00.000Z`, [F.staffA2]);
    await post("mgrA", `/jobs/${jid}/cancel`, { reason: "Customer moved house" }).expect(200);
    expect((await post("mgrA", `/jobs/${jid}/reopen`, { reason: "Changed mind" }).expect(409)).body.code).toBe("job_closed");
  });
});

describe("POST /jobs/:id/reopen without a clash", () => {
  it("needs no override, records a plain UPDATE, and ignores an unneeded override", async () => {
    const jid = await booked(`2026-12-30T08:00:00.000Z`, [F.staffA2]);
    await finish(jid, "staff2");
    const r = await post("mgrA", `/jobs/${jid}/reopen`, { reason: "Missed the windows", override: { reason: "Not needed here at all" } }).expect(200);
    expect(r.body.status).toBe("IN_PROGRESS");
    expect(await owner.auditLog.count({ where: { entity: "job", entityId: jid, action: "UPDATE", reason: "Missed the windows" } })).toBe(1);
    expect(await owner.scheduleOverride.count({ where: { jobId: jid } })).toBe(0);
  });
});
