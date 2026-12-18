/**
 * Phase 4a invoice follow-ups through the real HTTP app, migrations and RLS (run with API_DATABASE_URL = the dispatchly_api login):
 * `amountDueMinor` on the list (constant query count for 1 or 30 rows), the `q` search (literal wildcards, NUL, length, scope, paging),
 * `companyName` on the detail, and void refused while a payment is still PENDING.
 */
import type { INestApplication } from "@nestjs/common";
import { computeInvoiceTotals, InvoiceDetail as InvoiceDetailSchema, Invoice as InvoiceSchema, paged } from "@dispatchly/shared";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_CONFIG, type AppConfig } from "../../src/config/config.module.js";
import { PrismaService } from "../../src/db/prisma.service.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
let apiPrisma: PrismaClient;
/** Every statement the API's own client sends (counted, never printed: parameters can hold personal data). */
const statements: string[] = [];
const tokens: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const http = () => request(app.getHttpServer());
const get = (who: string, url: string) => http().get(url).set(as(who));
const post = (who: string, url: string, body: object = {}) => http().post(url).set(as(who)).send(body);
const list = (who: string, query: Record<string, string | number>) => get(who, "/invoices").query(query);

async function signIn(who: string, name: string) {
  const r = await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
  tokens[who] = r.body.accessToken;
}

/** Customers whose names hold every LIKE metacharacter and a quote. Fictional. */
const C = {
  plain: { id: id("cf", 1), name: "Teresa Villanueva" },
  pct: { id: id("cf", 2), name: "Ana 100% Clean" },
  under: { id: id("cf", 3), name: "Under_score Homes" },
  slash: { id: id("cf", 4), name: "Back\\slash Rentals" },
  quote: { id: id("cf", 5), name: "Liam O'Brien" },
  cityB: { id: id("cf", 6), name: "Bea Bautista" },
} as const;
const ADDR = { a: id("af", 1), b: id("af", 2) };
const PI = { regular: id("bf", 1) };

let slot = 0;
const nextStart = () => new Date(Date.UTC(2027, 3, 1, 1, 0) + slot++ * 86_400_000);

/** A job with no booking, moved to DONE by the owner one step at a time. */
async function doneJob(cityId: string, customerId: string, addressId: string): Promise<string> {
  const start = nextStart();
  const job = await owner.job.create({ data: { companyId: F.company, cityId, serviceId: F.svcRegular, customerId, addressId, scheduledStart: start, scheduledEnd: new Date(start.getTime() + 7_200_000) } });
  await owner.job.update({ where: { id: job.id }, data: { status: "IN_PROGRESS", startedAt: start } });
  await owner.job.update({ where: { id: job.id }, data: { status: "DONE", completedAt: new Date(start.getTime() + 3_600_000) } });
  return job.id;
}

async function invoiceFor(who: string, cityId: string, customerId: string, addressId: string, unitPriceMinor = 150_000): Promise<{ id: string; number: string; jobId: string }> {
  const jobId = await doneJob(cityId, customerId, addressId);
  const r = await post(who, "/invoices", { jobId, lines: [{ description: "Deep clean", unitPriceMinor, qty: 1 }] }).expect(201);
  return { id: r.body.id, number: r.body.number, jobId };
}

/** Quote -> sent -> accepted -> booked with staff1 -> DONE, so a deposit on the quote can be carried onto the invoice. */
async function quotedDoneJob(): Promise<{ jobId: string; quoteId: string }> {
  const q = await post("mgrA", "/quotes", { cityId: F.cityA, customerId: C.plain.id, lines: [{ priceItemId: PI.regular, qty: 1 }] }).expect(201);
  await post("mgrA", `/quotes/${q.body.id}/send`, {}).expect(200);
  await owner.quote.update({ where: { id: q.body.id }, data: { status: "ACCEPTED", acceptedAt: new Date(), acceptedByName: "Teresa Villanueva" } });
  const b = await post("mgrA", "/bookings", { quoteId: q.body.id, addressId: ADDR.a, startsAt: nextStart().toISOString(), crewUserIds: [F.staffA1] }).expect(201);
  await post("staff1", `/crew/jobs/${b.body.job.id}/start`).expect(200);
  await post("staff1", `/crew/jobs/${b.body.job.id}/finish`).expect(200);
  return { jobId: b.body.job.id, quoteId: q.body.id };
}

const deposit = (quoteId: string, status: "SUCCEEDED" | "PENDING" | "FAILED", amountMinor: number) =>
  owner.payment.create({ data: { companyId: F.company, cityId: F.cityA, quoteId, kind: "DEPOSIT", status, method: "CARD", amountMinor, ...(status === "SUCCEEDED" ? { paidAt: new Date() } : {}) } });

const cityA: Array<{ id: string; number: string; customer: string }> = [];
let cityBInvoice: { id: string; number: string; jobId: string };
let pendingDraft: string;
let partPaid: string;

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) =>
    b
      .overrideProvider(QUEUE_PORT)
      .useValue(new FakeQueue())
      // The real client, the real login, plus query events so the list's statements can be counted.
      .overrideProvider(PrismaService)
      .useFactory({
        factory: (config: AppConfig) => {
          apiPrisma = new PrismaClient({ datasources: { db: { url: config.DATABASE_URL } }, errorFormat: "minimal", log: [{ emit: "event", level: "query" }] });
          (apiPrisma as PrismaClient<{ log: [{ emit: "event"; level: "query" }] }>).$on("query", (e) => statements.push(e.query));
          return apiPrisma;
        },
        inject: [APP_CONFIG],
      }),
  { TRUST_PROXY: "0" }));
  for (const [who, name] of [["admin", "Ana Admin"], ["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["sub", "Subi Crew"]] as const) await signIn(who, name);
  await owner.customer.createMany({
    data: [
      ...[C.plain, C.pct, C.under, C.slash, C.quote].map((c, i) => ({ id: c.id, companyId: F.company, cityId: F.cityA, name: c.name, phone: `0917 444 000${i}` })),
      { id: C.cityB.id, companyId: F.company, cityId: F.cityB, name: C.cityB.name, phone: "0917 444 0009" },
    ],
  });
  await owner.address.createMany({
    data: [
      { id: ADDR.a, companyId: F.company, cityId: F.cityA, customerId: C.plain.id, line1: "12 Mabini St", postcode: "6000" },
      { id: ADDR.b, companyId: F.company, cityId: F.cityB, customerId: C.cityB.id, line1: "1 Bonifacio St", postcode: "7000" },
    ],
  });
  await owner.priceItem.create({ data: { id: PI.regular, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", unitPriceMinor: 250_000 } });

  // 26 plain invoices in city A: names cycle through the metacharacter customers; some sent.
  const names = [C.plain, C.plain, C.pct, C.under, C.slash, C.quote];
  for (let i = 0; i < 26; i++) {
    const c = names[i % names.length]!;
    const inv = await invoiceFor("mgrA", F.cityA, c.id, ADDR.a, 100_000 + i * 1_111);
    if (i % 3 === 0) await post("mgrA", `/invoices/${inv.id}/send`, { dueInDays: 7 }).expect(200);
    cityA.push({ id: inv.id, number: inv.number, customer: c.name });
  }
  // Money on some: two part-paid by a carried deposit, one draft carrying a PENDING deposit (paid 0), one fully covered.
  for (const [status, amount] of [["SUCCEEDED", 50_000], ["SUCCEEDED", 70_000], ["PENDING", 40_000], ["SUCCEEDED", 280_000]] as const) {
    const j = await quotedDoneJob();
    await deposit(j.quoteId, status, amount);
    const r = await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201);
    if (status === "PENDING") pendingDraft = r.body.id;
    else await post("mgrA", `/invoices/${r.body.id}/send`, {}).expect(200);
    if (amount === 50_000) partPaid = r.body.id;
    cityA.push({ id: r.body.id, number: r.body.number, customer: C.plain.name });
  }
  cityBInvoice = await invoiceFor("admin", F.cityB, C.cityB.id, ADDR.b);
});

afterAll(async () => {
  await close();
  await apiPrisma?.$disconnect();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("amountDueMinor on the list", () => {
  it("30 rows in city A: every item's amountDueMinor equals the detail's computeInvoiceTotals value", async () => {
    const r = await list("mgrA", { pageSize: 30 }).expect(200);
    expect(paged(InvoiceSchema.strict()).parse(r.body)).toBeTruthy();
    expect(r.body.total).toBe(30);
    expect(r.body.items).toHaveLength(30);
    let owing = 0, settled = 0, partly = 0;
    for (const item of r.body.items) {
      const d = InvoiceDetailSchema.parse((await get("mgrA", `/invoices/${item.id}`).expect(200)).body);
      const t = computeInvoiceTotals({ lines: d.lines, discountMinor: d.discountMinor, vatRateBps: d.vatRateBps, payments: d.payments });
      expect(item.amountDueMinor).toBe(t.amountDueMinor);
      expect(item.amountDueMinor).toBe(d.amountDueMinor);
      expect(item.amountDueMinor).toBe(Math.max(0, item.totalMinor - item.paidMinor));
      if (item.amountDueMinor === 0) settled++;
      else if (item.paidMinor > 0) partly++;
      else owing++;
    }
    expect([settled, partly, owing >= 20]).toEqual([1, 2, true]);
    expect(r.body.items.find((i: { id: string }) => i.id === partPaid)).toMatchObject({ status: "PART_PAID", paidMinor: 50_000 });
  });

  it("no N+1: the list sends the same statements for 1 row as for 30, with or without q (and few of them)", async () => {
    const countFor = async (query: Record<string, string | number>) => {
      statements.length = 0;
      await list("mgrA", query).expect(200);
      return statements.length;
    };
    const one = await countFor({ pageSize: 1 });
    const thirty = await countFor({ pageSize: 30 });
    const searched = await countFor({ pageSize: 30, q: "inv" });
    expect(thirty).toBe(one);
    expect(searched).toBe(one);
    // BEGIN, SET ROLE, set_config, the page, its customers, its jobs, the count, COMMIT (plus the auth guard's own lookups).
    expect(one).toBeLessThanOrEqual(12);
    // No statement reads invoice lines or payments for the list.
    statements.length = 0;
    await list("mgrA", { pageSize: 30 }).expect(200);
    expect(statements.some((s) => /"invoice_lines"|"payments"/.test(s))).toBe(false);
  });
});

describe("GET /invoices?q=", () => {
  const numbers = async (who: string, query: Record<string, string | number>) => {
    const r = await list(who, { pageSize: 100, ...query }).expect(200);
    return { total: r.body.total as number, numbers: (r.body.items as Array<{ number: string }>).map((i) => i.number).sort() };
  };
  const expected = (pred: (i: (typeof cityA)[number]) => boolean) => cityA.filter(pred).map((i) => i.number).sort();

  it("matches the invoice number, ignoring case, anywhere in it", async () => {
    const target = cityA[5]!.number;
    expect((await numbers("mgrA", { q: target.toLowerCase() })).numbers).toEqual([target]);
    expect((await numbers("mgrA", { q: `nv-${target.slice(-6)}` })).numbers).toEqual([target]);
  });
  it("matches the customer's name, ignoring case", async () => {
    expect((await numbers("mgrA", { q: "o'brien" })).numbers).toEqual(expected((i) => i.customer === C.quote.name));
    expect((await numbers("mgrA", { q: "  TERESA " })).numbers).toEqual(expected((i) => i.customer === C.plain.name));
  });
  it("matches the job reference", async () => {
    const job = await owner.job.findFirstOrThrow({ where: { invoices: { some: { id: cityA[7]!.id } } }, select: { reference: true } });
    expect((await numbers("mgrA", { q: job.reference })).numbers).toEqual([cityA[7]!.number]);
  });
  it("%, _ and \\ are literal: each finds only the name that holds it", async () => {
    expect((await numbers("mgrA", { q: "%" })).numbers).toEqual(expected((i) => i.customer === C.pct.name));
    expect((await numbers("mgrA", { q: "_" })).numbers).toEqual(expected((i) => i.customer === C.under.name));
    expect((await numbers("mgrA", { q: "\\" })).numbers).toEqual(expected((i) => i.customer === C.slash.name));
    expect((await numbers("mgrA", { q: "100%" })).numbers).toEqual(expected((i) => i.customer === C.pct.name));
    expect((await numbers("mgrA", { q: "%%" })).total).toBe(0);
    expect((await numbers("mgrA", { q: "Under_" })).total).toBe(expected((i) => i.customer === C.under.name).length);
    expect((await numbers("mgrA", { q: "Unders" })).total).toBe(0); // `_` does not match one character
  });
  it("quotes and SQL-looking text are just text (200, nothing widened, nothing broken)", async () => {
    expect((await numbers("mgrA", { q: "'" })).numbers).toEqual(expected((i) => i.customer === C.quote.name));
    expect((await numbers("mgrA", { q: '"' })).total).toBe(0);
    expect((await numbers("mgrA", { q: "' OR '1'='1" })).total).toBe(0);
    expect((await numbers("mgrA", { q: "x'); DROP TABLE invoices; --" })).total).toBe(0);
    expect(await owner.invoice.count({ where: { companyId: F.company } })).toBe(31);
  });
  it("NUL, more than 100 characters, 10 000 characters or a repeated q are 400; blank is no filter", async () => {
    for (const q of ["a\u0000b", "x".repeat(101), "x".repeat(10_000)]) {
      const r = await list("mgrA", { q }).expect(400);
      expect(r.body.code).toBe("validation_failed");
      expect(JSON.stringify(r.body)).not.toContain("xxxxxxxxxx");
    }
    await get("mgrA", "/invoices?q=a&q=b").expect(400);
    expect((await numbers("mgrA", { q: "x".repeat(100) })).total).toBe(0);
    expect((await numbers("mgrA", { q: "   " })).total).toBe(30);
  });
  it("combines with the other filters, and paging stays correct", async () => {
    const all = expected((i) => i.customer === C.plain.name);
    const drafts = await numbers("mgrA", { q: "teresa", status: "DRAFT" });
    const sent = await numbers("mgrA", { q: "teresa", status: "SENT" });
    expect(drafts.total + sent.total).toBeLessThanOrEqual(all.length);
    expect(drafts.numbers.every((n) => all.includes(n))).toBe(true);
    // Pages of 3 cover exactly the matches, once each, newest first.
    const pages: string[] = [];
    let total = -1;
    for (let page = 1; page <= Math.ceil(all.length / 3); page++) {
      const r = await list("mgrA", { q: "teresa", pageSize: 3, page }).expect(200);
      total = r.body.total;
      pages.push(...r.body.items.map((i: { number: string }) => i.number));
    }
    expect(total).toBe(all.length);
    expect([...pages].sort()).toEqual(all);
    expect(new Set(pages).size).toBe(pages.length);
  });
  it("is city-scoped: a manager never finds another city's invoice, whatever cityId says; the admin does", async () => {
    expect((await numbers("mgrA", { q: "bautista" })).total).toBe(0);
    expect((await numbers("mgrA", { q: "bautista", cityId: F.cityB })).total).toBe(0);
    expect((await numbers("mgrA", { q: cityBInvoice.number })).total).toBe(0);
    expect((await numbers("mgrB", { q: "bautista" })).numbers).toEqual([cityBInvoice.number]);
    expect((await numbers("admin", { q: "bautista" })).numbers).toEqual([cityBInvoice.number]);
    expect((await numbers("mgrB", { q: "teresa" })).total).toBe(0);
  });
  it("STAFF and SUBCONTRACTOR are still 403, with or without q", async () => {
    for (const who of ["staff1", "sub"]) {
      expect((await list(who, { q: "teresa" }).expect(403)).body.code).toBe("role_forbidden");
      await list(who, { q: "%" }).expect(403);
    }
  });
});

describe("companyName on the detail", () => {
  it("is the company's display name, and nothing else about the company is returned", async () => {
    const r = await get("mgrA", `/invoices/${cityA[0]!.id}`).expect(200);
    expect(InvoiceDetailSchema.strict().parse(r.body).companyName).toBe("Fixture Co");
    expect(Object.keys(r.body).filter((k) => k.startsWith("company"))).toEqual(["companyName"]);
    expect(JSON.stringify(r.body)).not.toMatch(/widgetKey|wk_|p2-fixture-co/);
  });
  it("comes back on create, send and void too", async () => {
    const inv = await invoiceFor("mgrA", F.cityA, C.plain.id, ADDR.a);
    expect((await get("mgrA", `/invoices/${inv.id}`).expect(200)).body.companyName).toBe("Fixture Co");
    expect((await post("mgrA", `/invoices/${inv.id}/void`, { reason: "Made by mistake" }).expect(200)).body.companyName).toBe("Fixture Co");
    // The extra invoice is VOID: it leaves the job free and does not change the counts above (they ran first).
  });
  it("another city's invoice is still 404 for a manager", async () => {
    expect((await get("mgrA", `/invoices/${cityBInvoice.id}`).expect(404)).body.code).toBe("not_found");
  });
});

describe("void while a payment is PENDING", () => {
  it("a draft carrying a PENDING deposit is 409 invoice_has_pending_payment and nothing moves", async () => {
    const r = await post("mgrA", `/invoices/${pendingDraft}/void`, { reason: "Wrong customer" }).expect(409);
    expect(r.body).toMatchObject({ code: "invoice_has_pending_payment", invoiceStatus: "DRAFT", status: 409 });
    const row = await owner.invoice.findUniqueOrThrow({ where: { id: pendingDraft } });
    expect([row.status, row.voidReason]).toEqual(["DRAFT", null]);
    expect(await owner.auditLog.count({ where: { entity: "invoice", entityId: pendingDraft, action: "UPDATE" } })).toBe(0);
  });
  it("the same for the admin, and once sent (SENT, paid 0, a PENDING deposit)", async () => {
    await post("admin", `/invoices/${pendingDraft}/void`, { reason: "Wrong customer" }).expect(409);
    expect((await post("mgrA", `/invoices/${pendingDraft}/send`, {}).expect(200)).body).toMatchObject({ status: "SENT", paidMinor: 0 });
    expect((await post("mgrA", `/invoices/${pendingDraft}/void`, { reason: "Wrong customer" }).expect(409)).body).toMatchObject({ code: "invoice_has_pending_payment", invoiceStatus: "SENT" });
  });
  it("another city's manager still gets 404 (not the 409 that would confirm it exists); staff 403", async () => {
    expect((await post("mgrB", `/invoices/${pendingDraft}/void`, { reason: "Wrong customer" }).expect(404)).body.code).toBe("not_found");
    await post("staff1", `/invoices/${pendingDraft}/void`, { reason: "Wrong customer" }).expect(403);
  });
  it("once the payment fails it can be voided", async () => {
    await owner.payment.updateMany({ where: { invoiceId: pendingDraft, status: "PENDING" }, data: { status: "FAILED" } });
    expect((await post("mgrA", `/invoices/${pendingDraft}/void`, { reason: "Wrong customer" }).expect(200)).body.status).toBe("VOID");
  });
  it("money received still wins over pending: invoice_has_payments", async () => {
    expect((await post("mgrA", `/invoices/${partPaid}/void`, { reason: "Wrong customer" }).expect(409)).body.code).toBe("invoice_has_payments");
  });
});
