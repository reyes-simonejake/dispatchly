/** Lead inbox and customers through the real HTTP app: scoping (404 vs 403), reassign, contact, dedupe, merge, timeline. */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
const queue = new FakeQueue();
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

let leadA1: string; // city A, staffA1
let leadA2: string; // city A, staffA2
let leadB: string; // city B

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(queue), { TRUST_PROXY: "0" }));
  await signIn("admin", "Ana Admin");
  await signIn("mgrA", "Mia Manager A");
  await signIn("mgrB", "Max Manager B");
  await signIn("staffA1", "Sam Staff One");
  await signIn("sub", "Subi Crew");
  const base = { companyId: F.company, serviceId: F.svcRegular, channel: "DIRECT" as const };
  const now = Date.now();
  leadA1 = (await owner.lead.create({ data: { ...base, cityId: F.cityA, name: "Lead One", phone: "0917 111 0001", status: "ASSIGNED", assigneeId: F.staffA1, slaDueAt: new Date(now + 10 * 60_000) } })).id;
  leadA2 = (await owner.lead.create({ data: { ...base, cityId: F.cityA, name: "Lead Two", phone: "0917 111 0002", status: "ASSIGNED", assigneeId: F.staffA2, slaDueAt: new Date(now - 60_000) } })).id;
  leadB = (await owner.lead.create({ data: { ...base, cityId: F.cityB, name: "Lead Bee", phone: "0917 111 0003" } })).id;
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("GET /leads", () => {
  it("manager sees only their city; admin sees both; staff only their own; subcontractor is 403", async () => {
    const m = await get("mgrA", "/leads").expect(200);
    expect(m.body.items.map((l: { id: string }) => l.id).sort()).toEqual([leadA1, leadA2].sort());
    const a = await get("admin", "/leads").expect(200);
    expect(a.body.total).toBe(3);
    const s = await get("staffA1", "/leads").expect(200);
    expect(s.body.items.map((l: { id: string }) => l.id)).toEqual([leadA1]);
    await get("sub", "/leads").expect(403);
    await request(app.getHttpServer()).get("/leads").expect(401);
  });

  it("filters by SLA state and reports minutes left", async () => {
    const r = await get("mgrA", "/leads?sla=BREACHED").expect(200);
    expect(r.body.items.map((l: { id: string }) => l.id)).toEqual([leadA2]);
    expect(r.body.items[0].sla.state).toBe("BREACHED");
    const ok = await get("mgrA", "/leads?sla=ON_TRACK").expect(200);
    expect(ok.body.items[0].sla).toMatchObject({ state: "ON_TRACK" });
  });

  it("rejects a bad query with 400", async () => {
    await get("mgrA", "/leads?pageSize=9999").expect(400);
    await get("mgrA", "/leads?status=NOPE").expect(400);
  });
});

describe("GET /leads/:id", () => {
  it("returns detail with routing and events; another city or someone else's lead is 404", async () => {
    const r = await get("mgrA", `/leads/${leadA1}`).expect(200);
    expect(r.body).toMatchObject({ id: leadA1, customerName: "Lead One" });
    expect(Array.isArray(r.body.events)).toBe(true);
    expect(Array.isArray(r.body.routing)).toBe(true);
    await get("mgrA", `/leads/${leadB}`).expect(404);
    await get("staffA1", `/leads/${leadA2}`).expect(404);
    await get("mgrA", "/leads/not-a-uuid").expect(400);
  });
});

describe("the lead timeline", () => {
  it("does not repeat the automatic 'received from the website form' line (the screens already show how a lead arrived)", async () => {
    const at = new Date();
    const event = { companyId: F.company, cityId: F.cityA, leadId: leadA1, kind: "STATUS" as const, at };
    await owner.leadEvent.create({ data: { ...event, text: "Lead received from the website form." } });
    await owner.leadEvent.create({ data: { ...event, text: "Customer called back." } });
    const r = await get("mgrA", `/leads/${leadA1}`).expect(200);
    const texts = r.body.events.map((e: { text: string }) => e.text);
    expect(texts).toContain("Customer called back.");
    expect(texts).not.toContain("Lead received from the website form.");
  });
});

describe("POST /leads/:id/reassign", () => {
  it("manager moves a lead: reason required, MANUAL decision, OVERRIDE audit, timeline event, new SLA job", async () => {
    await post("mgrA", `/leads/${leadA2}/reassign`, { assigneeId: F.staffA3 }).expect(400);
    const r = await post("mgrA", `/leads/${leadA2}/reassign`, { assigneeId: F.staffA3, reason: "Sol is on leave today" }).expect(200);
    expect(r.body.assigneeId).toBe(F.staffA3);
    const d = await owner.leadRoutingDecision.findFirstOrThrow({ where: { leadId: leadA2 } });
    expect(d).toMatchObject({ kind: "MANUAL", previousAssigneeId: F.staffA2, assigneeId: F.staffA3, actorId: F.mgrA, reason: "Sol is on leave today" });
    const audit = await owner.auditLog.findFirstOrThrow({ where: { entity: "lead", entityId: leadA2, action: "OVERRIDE" } });
    expect(audit.actorId).toBe(F.mgrA);
    expect(audit.reason).toBe("Sol is on leave today");
    // the new owner gets one in-app message, sent in the manager's name, without the free-text reason
    const messages = await owner.message.findMany({ where: { leadId: leadA2 } });
    expect(messages).toMatchObject([{ kind: "LEAD_REASSIGNED", channel: "IN_APP", recipientUserId: F.staffA3, actorId: F.mgrA, recipientMasked: "sk***@fixture.test" }]);
    expect(messages[0]!.body).not.toContain("leave");
    expect(queue.slaChecks.some((c) => c.leadId === leadA2)).toBe(true);
    expect((await get("mgrA", `/leads/${leadA2}`)).body.sla.state).toBe("ON_TRACK");
  });

  it("is 403 for staff, 404 for another city, 422 for an ineligible or same assignee", async () => {
    await post("staffA1", `/leads/${leadA1}/reassign`, { assigneeId: F.staffA2, reason: "not allowed" }).expect(403);
    await post("mgrB", `/leads/${leadA1}/reassign`, { assigneeId: F.mgrB, reason: "not my city" }).expect(404);
    const sub = await post("mgrA", `/leads/${leadA1}/reassign`, { assigneeId: F.sub, reason: "crew cannot take leads" }).expect(422);
    expect(sub.body.code).toBe("assignee_not_eligible");
    const same = await post("mgrA", `/leads/${leadA1}/reassign`, { assigneeId: F.staffA1, reason: "no change" }).expect(422);
    expect(same.body.code).toBe("same_assignee");
  });

  it("ignores an actorId smuggled in the body", async () => {
    const r = await post("mgrA", `/leads/${leadA1}/reassign`, { assigneeId: F.staffA2, reason: "balance load", actorId: F.admin });
    expect([200, 400]).toContain(r.status);
    const d = await owner.leadRoutingDecision.findMany({ where: { leadId: leadA1 } });
    for (const x of d) expect(x.actorId).toBe(F.mgrA);
  });
});

describe("POST /leads/:id/contact", () => {
  it("the owner records first contact once; status CONTACTED; SLA MET; repeating changes nothing", async () => {
    const lead = await owner.lead.create({ data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, channel: "DIRECT", name: "Contact Me", phone: "0917 111 0009", status: "ASSIGNED", assigneeId: F.staffA1, slaDueAt: new Date(Date.now() + 600_000) } });
    await post("mgrB", `/leads/${lead.id}/contact`).expect(404);
    const r = await post("staffA1", `/leads/${lead.id}/contact`, { note: "Called, booking tomorrow" }).expect(200);
    expect(r.body.status).toBe("CONTACTED");
    expect(r.body.sla.state).toBe("MET");
    const again = await post("staffA1", `/leads/${lead.id}/contact`).expect(200);
    expect(again.body.firstReplyAt).toBe(r.body.firstReplyAt);
    expect(await owner.leadEvent.count({ where: { leadId: lead.id, kind: "REPLIED" } })).toBe(1);
  });
});

describe("customers", () => {
  let c1: string;
  let c2: string;

  it("POST /customers creates (201), then matches by phone format (200) without overwriting", async () => {
    const a = await post("mgrA", "/customers", { name: "Teresa Villanueva", phone: "0917 222 3000", cityId: F.cityA }).expect(201);
    expect(a.body.created).toBe(true);
    c1 = a.body.customer.id;
    const b = await post("mgrA", "/customers", { name: "T. Villanueva", phone: "+63 917 222 3000", cityId: F.cityA }).expect(200);
    expect(b.body).toMatchObject({ created: false, matchedBy: "PHONE" });
    expect(b.body.customer.id).toBe(c1);
    expect(b.body.customer.name).toBe("Teresa Villanueva");
    await post("mgrA", "/customers", { name: "Wrong City", phone: "0917 222 4000", cityId: F.cityB }).expect(403);
    await post("staffA1", "/customers", { name: "Nope", phone: "0917 222 5000", cityId: F.cityA }).expect(403);
    await post("mgrA", "/customers", { name: "Bad", phone: "abc", cityId: F.cityA }).expect(400);
  });

  it("notes appear in detail and the timeline; other cities get 404", async () => {
    const n = await post("mgrA", `/customers/${c1}/notes`, { body: "Prefers mornings" }).expect(201);
    expect(n.body.by).toBe("Mia Manager A");
    const d = await get("mgrA", `/customers/${c1}`).expect(200);
    expect(d.body.notes).toHaveLength(1);
    const t = await get("mgrA", `/customers/${c1}/timeline`).expect(200);
    expect(t.body.items[0]).toMatchObject({ kind: "NOTE", text: "Prefers mornings" });
    await get("mgrB", `/customers/${c1}`).expect(404);
    await get("mgrB", `/customers/${c1}/timeline`).expect(404);
    await post("mgrB", `/customers/${c1}/notes`, { body: "sneaky" }).expect(404);
    await get("sub", `/customers/${c1}`).expect(403);
  });

  it("merge moves leads and notes, hides the duplicate, audits, and refuses same/foreign customers", async () => {
    const dup = await post("mgrA", "/customers", { name: "Teresa V", phone: "0917 222 6000", email: "tess@example.test", cityId: F.cityA }).expect(201);
    c2 = dup.body.customer.id;
    await owner.lead.update({ where: { id: leadA1 }, data: { customerId: c2 } });
    await post("mgrA", `/customers/${c2}/notes`, { body: "Duplicate's note" }).expect(201);
    await post("mgrA", "/customers/merge", { survivorId: c1, duplicateId: c1 }).expect(400);
    const m = await post("mgrA", "/customers/merge", { survivorId: c1, duplicateId: c2, reason: "same person" }).expect(200);
    expect(m.body.moved.leads).toBe(1);
    expect(m.body.moved.notes).toBeGreaterThanOrEqual(1);
    expect((await owner.lead.findUniqueOrThrow({ where: { id: leadA1 } })).customerId).toBe(c1);
    await get("mgrA", `/customers/${c2}`).expect(404);
    const list = await get("mgrA", "/customers?q=Teresa").expect(200);
    expect(list.body.items.map((c: { id: string }) => c.id)).toEqual([c1]);
    const audit = await owner.auditLog.findFirst({ where: { entity: "customer_merge", entityId: c1 } });
    expect(audit?.actorId).toBe(F.mgrA);
    await post("mgrB", "/customers/merge", { survivorId: c1, duplicateId: c2 }).expect(404);
    await post("staffA1", "/customers/merge", { survivorId: c1, duplicateId: c2 }).expect(403);
  });
});
