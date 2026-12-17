/**
 * Frontend gaps for Phase 3, through the real HTTP app and migrations: the price list, saved addresses, a quote's service, moving a job to
 * another person, working windows on /reference, and every assignee on a job row.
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

const P = { customer: id("c9", 1), addr1: id("ad", 1), addr2: id("ad", 2), lead: id("1e", 1), regular: id("b1", 1), deepPrice: id("b1", 2), cityBPrice: id("b1", 3), extra: id("b1", 4), customerB: id("c9", 2) };
const START = "2026-12-21T02:00:00.000Z";

async function booked(startsAt: string, crew: string[]): Promise<string> {
  const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.regular, qty: 1 }] }).expect(201);
  const sent = await post("mgrA", `/quotes/${q.body.id}/send`, {}).expect(200);
  await http().post(`/public/quotes/${sent.body.publicToken}/accept`).send({ name: "Teresa Villanueva" }).expect(200);
  const r = await post("mgrA", "/bookings", { quoteId: q.body.id, addressId: P.addr1, startsAt, crewUserIds: crew }).expect(201);
  return r.body.job.id;
}

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  for (const [who, name] of [["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["staff2", "Sol Staff Two"], ["sub", "Subi Crew"]] as const) await signIn(who, name);
  await owner.customer.create({ data: { id: P.customer, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 222 0001" } });
  await owner.address.create({ data: { id: P.addr1, companyId: F.company, cityId: F.cityA, customerId: P.customer, label: "Home", line1: "12 Mabini St", postcode: "6000", contactName: "Teresa", accessNotes: "Gate code 1234" } });
  await owner.address.create({ data: { id: P.addr2, companyId: F.company, cityId: F.cityA, customerId: P.customer, label: "Office", line1: "3 Rizal Ave", postcode: "6000" } });
  await owner.lead.create({ data: { id: P.lead, companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, channel: "DIRECT", name: "Teresa Villanueva", phone: "0917 222 0001", customerId: P.customer, status: "ASSIGNED", assigneeId: F.staffA1 } });
  await owner.priceItem.createMany({
    data: [
      { id: P.regular, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", sizeLabel: "2 bedroom", unitPriceMinor: 250_000 },
      { id: P.deepPrice, companyId: F.company, serviceId: F.svcDeep, name: "Deep clean", sizeLabel: "2 bedroom", unitPriceMinor: 480_000 },
      { id: P.cityBPrice, companyId: F.company, serviceId: F.svcRegular, cityId: F.cityB, name: "Regular clean B", unitPriceMinor: 300_000 },
      { id: P.extra, companyId: F.company, serviceId: F.svcRegular, kind: "EXTRA", name: "Inside oven", unitPriceMinor: 50_000, active: false },
    ],
  });
  await owner.checklistTemplate.createMany({ data: [{ companyId: F.company, serviceId: F.svcRegular, label: "Kitchen", sort: 1, required: true }] });
});
afterAll(async () => {
  await close();
  await owner.availabilityWindow.deleteMany({ where: { companyId: F.company } });
  await cleanup(owner);
  await owner.$disconnect();
});

describe("GET /price-items", () => {
  it("lists active items for the manager's city, with the service name and VAT-exclusive minor units", async () => {
    const r = await get("mgrA", `/price-items?cityId=${F.cityA}`).expect(200);
    const ids = r.body.map((i: { id: string }) => i.id);
    expect(ids).toEqual(expect.arrayContaining([P.regular, P.deepPrice]));
    expect(ids).not.toContain(P.extra); // inactive
    expect(ids).not.toContain(P.cityBPrice); // another city's price
    expect(r.body.find((i: { id: string }) => i.id === P.regular)).toEqual({ id: P.regular, serviceId: F.svcRegular, serviceName: "Regular clean", cityId: null, kind: "BASE", name: "Regular clean", sizeLabel: "2 bedroom", unitPriceMinor: 250_000, currency: "PHP" });
  });
  it("filters by service; STAFF may read it; a subcontractor and another city may not", async () => {
    const r = await get("staff1", `/price-items?serviceId=${F.svcDeep}`).expect(200);
    expect(r.body.map((i: { id: string }) => i.id)).toEqual([P.deepPrice]);
    await get("sub", "/price-items").expect(403);
    await get("mgrB", `/price-items?cityId=${F.cityA}`).expect(403);
    const own = (who: string) => get(who, "/price-items").expect(200).then((x) => x.body.map((i: { id: string }) => i.id));
    expect(await own("mgrB")).toContain(P.cityBPrice);
    expect(await own("mgrA")).not.toContain(P.cityBPrice); // RLS: another city's prices
  });
});

describe("GET /customers/:id/addresses", () => {
  it("lists saved addresses newest first with the site contact fields", async () => {
    const r = await get("mgrA", `/customers/${P.customer}/addresses`).expect(200);
    expect(r.body).toHaveLength(2);
    expect(r.body.find((a: { id: string }) => a.id === P.addr1)).toMatchObject({ label: "Home", line1: "12 Mabini St", postcode: "6000", contactName: "Teresa", accessNotes: "Gate code 1234", cityId: F.cityA });
    expect(Object.keys(r.body[0]).sort()).toEqual(["accessNotes", "cityId", "contactName", "id", "label", "latitude", "line1", "line2", "longitude", "postcode"]);
  });
  it("is 404 for another city, and 403 for STAFF (even with an open lead) and a subcontractor (SEC-39: managers only)", async () => {
    await get("mgrB", `/customers/${P.customer}/addresses`).expect(404);
    await get("staff2", `/customers/${P.customer}/addresses`).expect(403);
    await get("staff1", `/customers/${P.customer}/addresses`).expect(403); // staff1 owns the lead, still no gate codes
    await get("sub", `/customers/${P.customer}/addresses`).expect(403);
  });
});

describe("a quote's service", () => {
  it("is derived from the price-list lines and returned on create, get and list", async () => {
    const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.deepPrice, qty: 1 }] }).expect(201);
    expect(q.body.service).toEqual({ id: F.svcDeep, name: "Deep clean" });
    expect((await get("mgrA", `/quotes/${q.body.id}`).expect(200)).body.service).toEqual({ id: F.svcDeep, name: "Deep clean" });
    const list = await get("mgrA", `/quotes?customerId=${P.customer}`).expect(200);
    expect(list.body.items.find((x: { id: string }) => x.id === q.body.id).service.id).toBe(F.svcDeep);
  });
  it("an all-custom quote has no service; serviceId must match every price-list line", async () => {
    const custom = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, lines: [{ description: "Window cleaning", unitPriceMinor: 90_000, qty: 1 }] }).expect(201);
    expect(custom.body.service).toBeNull();
    const ok = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, serviceId: F.svcRegular, lines: [{ priceItemId: P.regular, qty: 1 }] }).expect(201);
    expect(ok.body.service.id).toBe(F.svcRegular);
    expect((await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, serviceId: F.svcDeep, lines: [{ priceItemId: P.regular, qty: 1 }] }).expect(422)).body.code).toBe("price_item_other_service");
    expect((await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.customer, serviceId: F.svcDeep, lines: [{ description: "Custom", unitPriceMinor: 1000, qty: 1 }] }).expect(422)).body.code).toBe("quote_service_needs_price_item");
  });
});

describe("POST /jobs/:id/reassign", () => {
  let jobId: string;
  it("swaps one person for another, keeps the lead flag, and audits it", async () => {
    jobId = await booked(START, [F.staffA1]);
    const r = await post("mgrA", `/jobs/${jobId}/reassign`, { fromUserId: F.staffA1, toUserId: F.staffA2 }).expect(200);
    expect(r.body.assignees.map((a: { userId: string; isLead: boolean }) => [a.userId, a.isLead])).toEqual([[F.staffA2, true]]);
    expect(await owner.auditLog.count({ where: { entity: "job_assignment", action: "UPDATE", entityId: { not: "" }, after: { path: ["userId"], equals: F.staffA2 } } })).toBeGreaterThanOrEqual(1);
  });
  it("checks only the new person: a busy target is a 409 and nothing changes; an override moves it", async () => {
    await booked("2026-12-22T02:00:00.000Z", [F.staffA1]); // staffA1 busy on the 22nd
    const other = await booked("2026-12-22T02:00:00.000Z", [F.staffA2]);
    const refused = await post("mgrA", `/jobs/${other}/reassign`, { fromUserId: F.staffA2, toUserId: F.staffA1 }).expect(409);
    expect(refused.body).toMatchObject({ code: "schedule_conflict", overrideAllowed: true });
    expect((await get("mgrA", `/jobs/${other}`).expect(200)).body.assignees.map((a: { userId: string }) => a.userId)).toEqual([F.staffA2]);
    await post("mgrA", `/jobs/${other}/reassign`, { fromUserId: F.staffA2, toUserId: F.staffA1, override: { reason: "Same team on both visits" } }).expect(200);
  });
  it("refuses bad moves with clear codes and keeps the guards", async () => {
    expect((await post("mgrA", `/jobs/${jobId}/reassign`, { fromUserId: F.staffA1, toUserId: F.staffA3 }).expect(422)).body.code).toBe("reassign_invalid"); // from not on job
    expect((await post("mgrA", `/jobs/${jobId}/reassign`, { fromUserId: F.staffA2, toUserId: F.staffA2 }).expect(400)).body.code).toBe("validation_failed");
    expect((await post("mgrA", `/jobs/${jobId}/reassign`, { fromUserId: F.staffA2, toUserId: F.mgrA }).expect(422)).body.code).toBe("crew_not_eligible");
    await post("staff1", `/jobs/${jobId}/reassign`, { fromUserId: F.staffA2, toUserId: F.staffA3 }).expect(403);
    await post("mgrB", `/jobs/${jobId}/reassign`, { fromUserId: F.staffA2, toUserId: F.staffA3 }).expect(404);
  });
});

describe("GET /reference working windows", () => {
  it("each person carries their working windows for the next two weeks", async () => {
    const soon = new Date(Date.now() + 2 * 86_400_000);
    const farOut = new Date(Date.now() + 40 * 86_400_000);
    await owner.availabilityWindow.createMany({
      data: [
        { companyId: F.company, userId: F.staffA1, startsAt: soon, endsAt: new Date(soon.getTime() + 8 * 3_600_000) },
        { companyId: F.company, userId: F.staffA1, startsAt: farOut, endsAt: new Date(farOut.getTime() + 8 * 3_600_000) },
      ],
    });
    const r = await get("mgrA", "/reference").expect(200);
    const one = r.body.people.find((p: { id: string }) => p.id === F.staffA1);
    expect(one.workingWindows).toEqual([{ startsAt: soon.toISOString(), endsAt: new Date(soon.getTime() + 8 * 3_600_000).toISOString() }]);
    expect(one.serviceIds).toEqual(expect.arrayContaining([F.svcRegular, F.svcDeep]));
    expect(r.body.people.find((p: { id: string }) => p.id === F.staffA2).workingWindows).toEqual([]);
  });
});

describe("GET /jobs rows", () => {
  it("every assignee shows on the row, lead first, and the assigneeId filter finds the job through any of them", async () => {
    const multi = await booked("2026-12-23T02:00:00.000Z", [F.staffA1, F.staffA2]);
    const r = await get("mgrA", `/jobs?cityId=${F.cityA}&assigneeId=${F.staffA2}&pageSize=100`).expect(200);
    const row = r.body.items.find((j: { id: string }) => j.id === multi);
    expect(row.assignees.map((a: { userId: string }) => a.userId).sort()).toEqual([F.staffA1, F.staffA2].sort());
    expect(row.assignees.filter((a: { isLead: boolean }) => a.isLead)).toHaveLength(1);
    expect(row.assignees[0].isLead).toBe(true);
  });
});
