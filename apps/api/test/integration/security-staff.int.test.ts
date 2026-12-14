/**
 * SEC-17 (API side): STAFF see only their own work and never a manager's reason. Also the DB follow-ups that need
 * the API: clearing matchUnverified, the merge refusal mapping and the SEC-21 refused-create answer.
 */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
const tokens: Record<string, string> = {};

const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const get = (who: string, url: string) => request(app.getHttpServer()).get(url).set(as(who));
const post = (who: string, url: string, body: object = {}) => request(app.getHttpServer()).post(url).set(as(who)).send(body);
async function signIn(who: string, name: string) {
  const r = await request(app.getHttpServer()).post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
  tokens[who] = r.body.accessToken;
}

const SECRET = "performance-concern-reason";
const FIRST_OWNER_TEXT = "Assigned to Sol Staff Two in 0s. Skipped: Bea (at capacity 6 of 6).";
const MERGE_SECRET = "complaint-about-colleague-reason";
let moved: string;
let theirs: string;
let customer: string;
let otherCustomer: string;

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  await signIn("mgrA", "Mia Manager A");
  await signIn("mgrB", "Max Manager B");
  await signIn("admin", "Ana Admin");
  await signIn("staffA1", "Sam Staff One");
  customer = (await post("mgrA", "/customers", { name: "Teresa Villanueva", phone: "0917 700 0001", cityId: F.cityA }).expect(201)).body.customer.id;
  otherCustomer = (await post("mgrA", "/customers", { name: "Other Person", phone: "0917 700 0002", cityId: F.cityA }).expect(201)).body.customer.id;
  const base = { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, channel: "DIRECT" as const, status: "ASSIGNED" as const, slaDueAt: new Date(Date.now() + 600_000) };
  await owner.lead.create({ data: { ...base, name: "Mine", phone: "0917 700 0001", customerId: customer, assigneeId: F.staffA1 } });
  moved = (await owner.lead.create({ data: { ...base, name: "Moved", phone: "0917 700 0003", assigneeId: F.staffA2 } })).id;
  theirs = (await owner.lead.create({ data: { ...base, name: "Theirs", phone: "0917 700 0002", customerId: otherCustomer, assigneeId: F.staffA2, matchUnverified: true } })).id;
  await owner.leadRoutingDecision.create({
    data: { companyId: F.company, cityId: F.cityA, leadId: moved, assigneeId: F.staffA2, kind: "INITIAL", rule: "weighted", ruleVersion: 1, explanation: "Assigned to Sol Staff Two: fewest open leads.", candidates: [{ userId: F.staffA2, name: "Sol Staff Two", eligible: true, selected: true, reasons: ["city match"] }] }, // legacy shape: no openLeads/capacity/weight
  });
  await owner.leadEvent.create({ data: { companyId: F.company, cityId: F.cityA, leadId: moved, kind: "ASSIGNED", text: FIRST_OWNER_TEXT } });
  await post("mgrA", `/leads/${moved}/reassign`, { assigneeId: F.staffA1, reason: SECRET }).expect(200);
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("SEC-17: STAFF", () => {
  it("is told a manager assigned the lead, not the previous owner's explanation, in list and detail", async () => {
    const list = (await get("staffA1", "/leads").expect(200)).body.items;
    const row = list.find((l: { id: string }) => l.id === moved);
    expect(row.routingExplanation).toBe("Assigned to you by a manager");
    const detail = (await get("staffA1", `/leads/${moved}`).expect(200)).body;
    expect(detail.routingExplanation).toBe("Assigned to you by a manager");
    expect(JSON.stringify([list, detail])).not.toContain(SECRET);
    expect(detail.routing.every((d: { kind: string; reason: string | null }) => d.kind !== "MANUAL" && d.reason === null)).toBe(true);
  });

  it("does not repeat the first owner's routing text in events or the customer timeline", async () => {
    const detail = (await get("staffA1", `/leads/${moved}`).expect(200)).body;
    expect(JSON.stringify(detail.events)).not.toContain("Sol Staff Two");
    expect(JSON.stringify(detail.events)).not.toContain(SECRET);
    const mgr = (await get("mgrA", `/leads/${moved}`).expect(200)).body;
    expect(JSON.stringify(mgr.events)).toContain(FIRST_OWNER_TEXT);
    await owner.lead.update({ where: { id: moved }, data: { customerId: customer } });
    const tl = (await get("staffA1", `/customers/${customer}/timeline`).expect(200)).body;
    expect(JSON.stringify(tl)).not.toContain("Sol Staff Two");
    await owner.lead.update({ where: { id: moved }, data: { customerId: null } });
  });

  it("opens a lead whose stored routing decision is of an older shape (manager and staff)", async () => {
    const m = (await get("mgrA", `/leads/${moved}`).expect(200)).body;
    expect(m.routing.find((d: { kind: string }) => d.kind === "INITIAL").candidates[0].openLeads).toBe(0);
  });

  it("while the manager still sees the reason", async () => {
    const detail = (await get("mgrA", `/leads/${moved}`).expect(200)).body;
    expect(detail.routingExplanation).toContain(SECRET);
  });

  it("gets 404 for a colleague's lead and customer, and does not list them", async () => {
    await get("staffA1", `/leads/${theirs}`).expect(404);
    await get("staffA1", `/customers/${otherCustomer}`).expect(404);
    await get("staffA1", `/customers/${otherCustomer}/timeline`).expect(404);
    await post("staffA1", `/customers/${otherCustomer}/notes`, { body: "nosy" }).expect(404);
    const list = (await get("staffA1", "/customers").expect(200)).body;
    expect(list.items.map((c: { id: string }) => c.id)).toEqual([customer]);
    expect(list.total).toBe(1);
  });

  it("never reads the manager's merge reason on a customer", async () => {
    const dup = (await post("mgrA", "/customers", { name: "Teresa V", phone: "0917 700 0004", cityId: F.cityA }).expect(201)).body.customer.id;
    await post("mgrA", "/customers/merge", { survivorId: customer, duplicateId: dup, reason: MERGE_SECRET }).expect(200);
    const detail = (await get("staffA1", `/customers/${customer}`).expect(200)).body;
    const timeline = (await get("staffA1", `/customers/${customer}/timeline`).expect(200)).body;
    expect(JSON.stringify([detail, timeline])).not.toContain(MERGE_SECRET);
    expect(JSON.stringify(detail)).toContain("Merged duplicate customer");
    expect(JSON.stringify((await get("mgrA", `/customers/${customer}`)).body)).toContain(MERGE_SECRET);
  });
});

describe("matchUnverified (SEC-20 follow-up)", () => {
  it("is on the inbox row and the detail; a manager clears it, audited, with a timeline note", async () => {
    expect((await get("mgrA", `/leads/${theirs}`).expect(200)).body.matchUnverified).toBe(true);
    expect((await get("mgrA", "/leads?q=Theirs")).body.items[0].matchUnverified).toBe(true);
    await post("staffA1", `/leads/${theirs}/verify-match`).expect(403);
    await post("mgrB", `/leads/${theirs}/verify-match`).expect(404);
    const r = await post("mgrA", `/leads/${theirs}/verify-match`).expect(200);
    expect(r.body.matchUnverified).toBe(false);
    await post("mgrA", `/leads/${theirs}/verify-match`).expect(200);
    expect(await owner.leadEvent.count({ where: { leadId: theirs, kind: "NOTE" } })).toBe(1);
    expect(await owner.auditLog.count({ where: { entity: "lead", entityId: theirs, actorId: F.mgrA } })).toBe(2);
  });
});

describe("merge refusal and refused creates (SEC-21)", () => {
  it("a manager merging a customer with records in another city gets 403", async () => {
    const dup = (await post("mgrA", "/customers", { name: "Cross City", phone: "0917 700 0005", cityId: F.cityA }).expect(201)).body.customer.id;
    await owner.lead.create({ data: { companyId: F.company, cityId: F.cityB, serviceId: F.svcRegular, channel: "DIRECT", name: "Cross City", phone: "0917 700 0005", customerId: dup } });
    const r = await post("mgrA", "/customers/merge", { survivorId: customer, duplicateId: dup }).expect(403);
    expect(r.body.code).toBe("forbidden");
  });

  it("answers a create that hits another city's contact without saying so, and stops after five", async () => {
    const attempt = () => post("mgrB", "/customers", { name: "Probe", phone: "0917 700 0001", cityId: F.cityB });
    const r = await attempt().expect(403);
    expect(r.body.code).toBe("customer_not_added");
    expect(JSON.stringify(r.body)).not.toMatch(/exist|belong|another|other city|outside|duplicate|Teresa/i);
    for (let i = 0; i < 4; i++) await attempt().expect(403);
    const limited = await attempt().expect(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    // also for a number nobody has: the limit itself tells nothing
    await post("mgrB", "/customers", { name: "Fresh", phone: "0917 700 0999", cityId: F.cityB }).expect(429);
  });
});
