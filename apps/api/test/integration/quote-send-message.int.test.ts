/**
 * What `POST /quotes/:id/send` does, on the real migrations: it freezes the quote, moves the lead, and asks the quote queue for ONE row in the
 * messages log (demo-log: nothing leaves the system). The row is written by the queue job as SYSTEM, never holds the customer link, and is
 * idempotent. Also: custom lines are a manager's call, and crew never see quotes.
 */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QuotesService } from "../../src/quotes/quotes.service.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp, quoteMessages } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
const tokens: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const http = () => request(app.getHttpServer());
const post = (who: string, url: string, body: object = {}) => http().post(url).set(as(who)).send(body);
const P = { withEmail: id("c9", 11), phoneOnly: id("c9", 12), price: id("b1", 11), lead: id("1e", 11) };

async function signIn(who: string, name: string) {
  const r = await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
  tokens[who] = r.body.accessToken;
}
const draft = async (who: string, customerId: string, extra: object = {}) =>
  (await post(who, "/quotes", { cityId: F.cityA, customerId, lines: [{ priceItemId: P.price, qty: 1 }], ...extra }).expect(201)).body.id as string;

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  for (const [who, name] of [["mgrA", "Mia Manager A"], ["staff1", "Sam Staff One"], ["sub", "Subi Crew"]] as const) await signIn(who, name);
  await owner.customer.create({ data: { id: P.withEmail, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 222 0011", email: "teresa@fixture.test" } });
  await owner.customer.create({ data: { id: P.phoneOnly, companyId: F.company, cityId: F.cityA, name: "Bea Bautista", phone: "0917 222 0012" } });
  await owner.lead.create({ data: { id: P.lead, companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, channel: "DIRECT", name: "Teresa Villanueva", phone: "0917 222 0011", customerId: P.withEmail, status: "ASSIGNED", assigneeId: F.staffA1 } });
  await owner.priceItem.create({ data: { id: P.price, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", unitPriceMinor: 250_000 } });
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});
beforeEach(() => {
  quoteMessages.jobs = [];
  quoteMessages.fail = false;
});

const messagesOf = (quoteId: string) => owner.message.findMany({ where: { dedupeKey: `quote-sent:${quoteId}` } });

describe("POST /quotes/:id/send", () => {
  it("queues one message job and writes no row inline", async () => {
    const qid = await draft("mgrA", P.withEmail);
    await post("mgrA", `/quotes/${qid}/send`, {}).expect(200);
    expect(quoteMessages.jobs).toEqual([{ companyId: F.company, quoteId: qid }]);
    expect(await messagesOf(qid)).toHaveLength(0);
  });

  it("the job writes one demo-log e-mail row: masked address, no link, no token, repeat is a no-op", async () => {
    const qid = await draft("mgrA", P.withEmail);
    const sent = await post("mgrA", `/quotes/${qid}/send`, {}).expect(200);
    const svc = app.get(QuotesService);
    expect(await svc.writeSentMessage(F.company, qid)).toBe(true);
    expect(await svc.writeSentMessage(F.company, qid)).toBe(false);
    const rows = await messagesOf(qid);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "QUOTE_SENT", channel: "EMAIL", status: "SENT", provider: "demo-log", template: "quote.sent", recipientCustomerId: P.withEmail, recipientMasked: "te***@fixture.test", actorId: null });
    const text = `${rows[0]!.subject} ${rows[0]!.body} ${rows[0]!.recipientMasked}`;
    for (const secret of [sent.body.publicToken, "teresa@fixture.test", "/quote/"]) expect(text).not.toContain(secret);
  });

  it("falls back to SMS when the customer has no e-mail, and the row stays masked", async () => {
    const qid = await draft("mgrA", P.phoneOnly);
    await post("mgrA", `/quotes/${qid}/send`, {}).expect(200);
    await app.get(QuotesService).writeSentMessage(F.company, qid);
    expect((await messagesOf(qid))[0]).toMatchObject({ channel: "SMS", subject: null, recipientMasked: "*** *** 0012" });
  });

  it("a STAFF member's send is logged too (the job is SYSTEM; staff cannot write that table), and the lead moves to Quoted", async () => {
    const qid = (await post("staff1", "/quotes", { cityId: F.cityA, customerId: P.withEmail, leadId: P.lead, lines: [{ priceItemId: P.price, qty: 1 }] }).expect(201)).body.id as string;
    await post("staff1", `/quotes/${qid}/send`, {}).expect(200);
    expect(quoteMessages.jobs).toHaveLength(1);
    await app.get(QuotesService).writeSentMessage(F.company, qid);
    const [row] = await messagesOf(qid);
    expect(row).toMatchObject({ leadId: P.lead });
    expect((await owner.lead.findUnique({ where: { id: P.lead } }))?.status).toBe("QUOTED");
  });

  it("a queue outage does not fail the send (the quote is sent; the log just has no row)", async () => {
    quoteMessages.fail = true;
    const qid = await draft("mgrA", P.withEmail);
    await post("mgrA", `/quotes/${qid}/send`, {}).expect(200);
    expect((await owner.quote.findUnique({ where: { id: qid } }))?.status).toBe("SENT");
  });

  it("the job refuses (so the queue retries) while the quote is still a draft", async () => {
    const qid = await draft("mgrA", P.withEmail);
    await expect(app.get(QuotesService).writeSentMessage(F.company, qid)).rejects.toThrow(/not sent yet/);
  });

  it("a draft is not sent twice (409) and queues nothing the second time", async () => {
    const qid = await draft("mgrA", P.withEmail);
    await post("mgrA", `/quotes/${qid}/send`, {}).expect(200);
    quoteMessages.jobs = [];
    await post("mgrA", `/quotes/${qid}/send`, {}).expect(409);
    expect(quoteMessages.jobs).toHaveLength(0);
  });
});

describe("custom lines", () => {
  const custom = { lines: [{ description: "Oven deep clean", unitPriceMinor: 80_000, qty: 1 }] };
  it("a manager may price a custom line (kept as a line with no price item, all-custom quote has no service)", async () => {
    const r = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: P.withEmail, ...custom }).expect(201);
    expect(r.body.lines[0]).toMatchObject({ priceItemId: null, description: "Oven deep clean", unitPriceMinor: 80_000, totalMinor: 80_000 });
    expect(r.body.service).toBeNull();
  });
  it("STAFF get 403 quote_needs_manager; crew get 403 on every quotes route", async () => {
    expect((await post("staff1", "/quotes", { cityId: F.cityA, customerId: P.withEmail, leadId: P.lead, ...custom }).expect(403)).body.code).toBe("quote_needs_manager");
    await post("sub", "/quotes", { cityId: F.cityA, customerId: P.withEmail, ...custom }).expect(403);
  });
});
