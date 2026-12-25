/**
 * SEC-39 and SEC-40 (roles/security/reports/2026-12-17-phase3-followups-review.md), through the real app and migrations.
 *
 * SEC-39: `GET /customers/:id/addresses` is manager-only. A STAFF member whose only link is an old LOST lead got every saved address with
 * its access notes; now STAFF get 403 whatever their link, and managers still get the list.
 * SEC-40: the API's STAFF customer scope mirrors the SEC-32 window. Over HTTP, RLS already hides an old job's customer, so the API check is
 * proved on its own by running the service in a SYSTEM database session (RLS does not narrow by person there): only the API filter can
 * answer 404. Fictional data only.
 */
import type { INestApplication } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../../src/auth/principal.js";
import { CustomersService } from "../../src/customers/customers.service.js";
import { DbContextService } from "../../src/db/db-context.service.js";
import { systemContext } from "../../src/db/session-context.js";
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

const P = {
  lostCustomer: id("c9", 1), lostAddr1: id("ad", 1), lostAddr2: id("ad", 2), lostLead: id("1e", 1),
  oldCustomer: id("c9", 2), oldAddr: id("ad", 3),
  nowCustomer: id("c9", 3), nowAddr: id("ad", 4),
  price: id("b1", 1),
};
const staff2: Principal = { userId: F.staffA2, companyId: F.company, role: "STAFF", cityIds: [F.cityA] };
const HOUR = 3_600_000;

/** A booked job for staff2 (quote, accept, booking). */
async function bookedFor(customerId: string, addressId: string, startsAt: string, override?: { reason: string }): Promise<string> {
  const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId, lines: [{ priceItemId: P.price, qty: 1 }] }).expect(201);
  const sent = await post("mgrA", `/quotes/${q.body.id}/send`, {}).expect(200);
  await http().post(`/public/quotes/${sent.body.publicToken}/accept`).send({ name: "Rowena Dimaculangan" }).expect(200);
  const b = await post("mgrA", "/bookings", { quoteId: q.body.id, addressId, serviceId: F.svcRegular, startsAt, crewUserIds: [F.staffA2], override }).expect(201);
  return b.body.job.id;
}

/** Runs the real service in a SYSTEM session: RLS leaves every customer of the company visible, so only the API scope decides. */
const asSystem = <T>(work: (s: CustomersService) => Promise<T>) => app.get(DbContextService).run(systemContext(F.company), () => work(app.get(CustomersService)));

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  for (const [who, name] of [["admin", "Ana Admin"], ["mgrA", "Mia Manager A"], ["staff1", "Sam Staff One"], ["staff2", "Sol Staff Two"]] as const) {
    tokens[who] = (await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200)).body.accessToken;
  }
  await owner.customer.createMany({
    data: [
      { id: P.lostCustomer, companyId: F.company, cityId: F.cityA, name: "Rowena Dimaculangan", phone: "0917 555 0101" },
      { id: P.oldCustomer, companyId: F.company, cityId: F.cityA, name: "Bayani Salcedo", phone: "0917 555 0102" },
      { id: P.nowCustomer, companyId: F.company, cityId: F.cityA, name: "Lualhati Ocampo", phone: "0917 555 0103" },
    ],
  });
  await owner.address.createMany({
    data: [
      { id: P.lostAddr1, companyId: F.company, cityId: F.cityA, customerId: P.lostCustomer, label: "Home", line1: "12 Mabini St", postcode: "6000", contactName: "Rowena", accessNotes: "Gate code 4821" },
      { id: P.lostAddr2, companyId: F.company, cityId: F.cityA, customerId: P.lostCustomer, label: "Office", line1: "3 Rizal Ave", postcode: "6000", accessNotes: "Office key 7730" },
      { id: P.oldAddr, companyId: F.company, cityId: F.cityA, customerId: P.oldCustomer, line1: "8 Luna St", postcode: "6000", accessNotes: "Side door 1190" },
      { id: P.nowAddr, companyId: F.company, cityId: F.cityA, customerId: P.nowCustomer, line1: "21 Bonifacio Rd", postcode: "6000", accessNotes: "Ring twice" },
    ],
  });
  // staff1's only link to this customer: a lead LOST almost two years ago.
  await owner.lead.create({
    data: { id: P.lostLead, companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, channel: "DIRECT", name: "Rowena Dimaculangan", phone: "0917 555 0101", customerId: P.lostCustomer, status: "LOST", assigneeId: F.staffA1, createdAt: new Date("2025-01-01T01:00:00.000Z") },
  });
  await owner.priceItem.create({ data: { id: P.price, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", sizeLabel: "2 bedroom", unitPriceMinor: 250_000 } });
  await owner.checklistTemplate.create({ data: { companyId: F.company, serviceId: F.svcRegular, label: "Kitchen", sort: 1, required: true } });

  // staff2: one job done, then moved 60 days into the past; one job starting in about two hours (inside the window).
  const oldJob = await bookedFor(P.oldCustomer, P.oldAddr, new Date(Date.UTC(2027, 1, 1, 2, 0)).toISOString());
  await post("staff2", `/crew/jobs/${oldJob}/start`).expect(200);
  const detail = await get("staff2", `/crew/jobs/${oldJob}`).expect(200);
  for (const item of detail.body.checklist) await http().patch(`/crew/jobs/${oldJob}/checklist/${item.id}`).set(as("staff2")).send({ done: true }).expect(200);
  await post("staff2", `/crew/jobs/${oldJob}/finish`).expect(200);
  await owner.$transaction([
    owner.$executeRaw`SET LOCAL session_replication_role = replica`,
    owner.$executeRaw`UPDATE "jobs" SET "scheduledStart" = now() - interval '60 days' - interval '2 hours', "scheduledEnd" = now() - interval '60 days', "startedAt" = now() - interval '60 days' - interval '2 hours', "completedAt" = now() - interval '60 days' WHERE id = ${oldJob}::uuid`,
  ]);
  const soon = new Date(Math.ceil((Date.now() + 2 * HOUR) / HOUR) * HOUR).toISOString();
  // "About two hours from now" is outside working hours for much of the day: the manager books it anyway, so this file passes at any hour.
  await bookedFor(P.nowCustomer, P.nowAddr, soon, { reason: "Test: the job must start inside the address window" });
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("SEC-39: saved addresses are for managers only", () => {
  it("SEC-39: STAFF whose only link is an old LOST lead get 403 and no access notes", async () => {
    const r = await get("staff1", `/customers/${P.lostCustomer}/addresses`);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain("4821");
    expect(JSON.stringify(r.body)).not.toContain("7730");
  });
  it("SEC-39: STAFF inside the SEC-32 window of a job still get 403 (they use the crew job instead)", async () => {
    await get("staff2", `/customers/${P.nowCustomer}/addresses`).expect(403);
  });
  it("SEC-39: the city manager and the admin still get the addresses with access notes", async () => {
    for (const who of ["mgrA", "admin"]) {
      const r = await get(who, `/customers/${P.lostCustomer}/addresses`).expect(200);
      expect(r.body.map((a: { accessNotes: string }) => a.accessNotes).sort()).toEqual(["Gate code 4821", "Office key 7730"]);
    }
  });
});

describe("SEC-40: the API's STAFF customer scope has the SEC-32 window too", () => {
  it("SEC-40 (HTTP): staff on a job finished 60 days ago get 404 on the customer, its timeline, and an empty search", async () => {
    await get("staff2", `/customers/${P.oldCustomer}`).expect(404);
    await get("staff2", `/customers/${P.oldCustomer}/timeline`).expect(404);
    const list = await get("staff2", "/customers?q=Bayani").expect(200);
    expect(list.body.total).toBe(0);
  });
  it("SEC-40 (HTTP): staff inside the window still see the customer", async () => {
    const r = await get("staff2", `/customers/${P.nowCustomer}`).expect(200);
    expect(r.body.name).toBe("Lualhati Ocampo");
    const list = await get("staff2", "/customers?q=Lualhati").expect(200);
    expect(list.body.total).toBe(1);
  });
  it("SEC-40 (API alone): with RLS not narrowing by person, the service still answers 404 for the 60-day-old job's customer", async () => {
    // Control: the SYSTEM session really can read the customer, so a 404 below comes from the API filter and not from RLS.
    expect(await asSystem(async () => app.get(DbContextService).tx.customer.count({ where: { id: P.oldCustomer } }))).toBe(1);
    await expect(asSystem((s) => s.get(P.oldCustomer, staff2))).rejects.toMatchObject({ status: 404 });
    await expect(asSystem((s) => s.timeline(P.oldCustomer, 1, 20, staff2))).rejects.toMatchObject({ status: 404 });
    await expect(asSystem((s) => s.addresses(P.oldCustomer, staff2))).rejects.toMatchObject({ status: 404 });
    const list = await asSystem((s) => s.list({ q: "Bayani", page: 1, pageSize: 20 }, staff2));
    expect(list.total).toBe(0);
  });
  it("SEC-40 (API alone): inside the window the service still returns the customer to the assigned staff", async () => {
    const c = await asSystem((s) => s.get(P.nowCustomer, staff2));
    expect(c.id).toBe(P.nowCustomer);
    const list = await asSystem((s) => s.list({ q: "Lualhati", page: 1, pageSize: 20 }, staff2));
    expect(list.items.map((x) => x.id)).toEqual([P.nowCustomer]);
  });
  it("SEC-40 (API alone): the lead path is unchanged (not time-limited, as in the database)", async () => {
    const c = await asSystem((s) => s.get(P.lostCustomer, { ...staff2, userId: F.staffA1 }));
    expect(c.id).toBe(P.lostCustomer);
  });
});
