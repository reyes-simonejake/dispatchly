/**
 * Phase 4a invoices through the real HTTP app, the real migrations and RLS (run it with API_DATABASE_URL = the dispatchly_api login):
 * generate from a DONE job (copying the accepted quote, or manager lines), the deposit carried in the same transaction, totals equal the
 * shared function, one live invoice per job, send and void transitions, the database freeze, role and city scope with no existence leak,
 * distinct numbers under concurrency, and the customer merge still re-pointing invoices.
 */
import type { INestApplication } from "@nestjs/common";
import { bpsOfMinor, computeInvoiceTotals, InvoiceDetail as InvoiceDetailSchema, Invoice as InvoiceSchema, paged, QUOTE_DEPOSIT_BPS } from "@dispatchly/shared";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mapDatabaseError } from "../../src/common/db-errors.js";
import { DbContextService } from "../../src/db/db-context.service.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
let db: DbContextService;
const tokens: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const http = () => request(app.getHttpServer());
const get = (who: string, url: string) => http().get(url).set(as(who));
const post = (who: string, url: string, body: object = {}) => http().post(url).set(as(who)).send(body);

async function signIn(who: string, name: string) {
  const r = await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
  tokens[who] = r.body.accessToken;
}

const P = {
  customer: id("ca", 1), dup: id("ca", 2), customerB: id("ca", 3), foreign: id("ca", 4),
  addr: id("aa", 1), addrDup: id("aa", 2), addrB: id("aa", 3), addrForeign: id("aa", 4),
  regular: id("ba", 1), oven: id("ba", 2), foreignSvc: id("5f", 1),
};
const REASON = "Loyal customer, third clean this year";

/** One booking a day at 09:00 Manila, so the one crew member never clashes and stays inside the working day. */
let slot = 0;
const nextStart = () => new Date(Date.UTC(2027, 1, 1, 1, 0) + slot++ * 86_400_000).toISOString();

/** Quote (optionally discounted) -> sent -> accepted -> booked with staff1. Returns the job and quote ids. */
async function booked(opts: { customerId?: string; addressId?: string; discount?: number } = {}): Promise<{ jobId: string; quoteId: string }> {
  const q = await post("mgrA", "/quotes", {
    cityId: F.cityA, customerId: opts.customerId ?? P.customer,
    lines: [{ priceItemId: P.regular, qty: 2 }, { priceItemId: P.oven, qty: 1 }, { description: "Balcony", unitPriceMinor: 33_333, qty: 1 }],
    ...(opts.discount ? { discountMinor: opts.discount, discountReason: REASON } : {}),
  }).expect(201);
  const sent = await post("mgrA", `/quotes/${q.body.id}/send`, {}).expect(200);
  // Accepted as the customer would (the public route is rate limited per address; it has its own suites).
  await owner.quote.update({ where: { id: sent.body.id }, data: { status: "ACCEPTED", acceptedAt: new Date(), acceptedByName: "Teresa Villanueva" } });
  const b = await post("mgrA", "/bookings", { quoteId: q.body.id, addressId: opts.addressId ?? P.addr, startsAt: nextStart(), crewUserIds: [F.staffA1] }).expect(201);
  return { jobId: b.body.job.id, quoteId: q.body.id };
}

async function finish(jobId: string) {
  await post("staff1", `/crew/jobs/${jobId}/start`).expect(200);
  await post("staff1", `/crew/jobs/${jobId}/finish`).expect(200);
}

async function doneJob(opts: Parameters<typeof booked>[0] = {}) {
  const j = await booked(opts);
  await finish(j.jobId);
  return j;
}

/** A job with no booking (so no quote), moved to DONE by the owner one step at a time (the database allows no shortcut). */
async function doneJobWithoutQuote(companyId: string, cityId: string, serviceId: string, customerId: string, addressId: string): Promise<string> {
  const start = new Date(nextStart());
  const job = await owner.job.create({ data: { companyId, cityId, serviceId, customerId, addressId, scheduledStart: start, scheduledEnd: new Date(start.getTime() + 7_200_000) } });
  await owner.job.update({ where: { id: job.id }, data: { status: "IN_PROGRESS", startedAt: start } });
  await owner.job.update({ where: { id: job.id }, data: { status: "DONE", completedAt: new Date(start.getTime() + 3_600_000) } });
  return job.id;
}

const ctx = (userId: string, role: "ADMIN" | "CITY_MANAGER" | "STAFF" | "SUBCONTRACTOR", cityIds: string[] = [F.cityA]) => ({ companyId: F.company, userId, role, cityIds });

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  db = app.get(DbContextService);
  for (const [who, name] of [["admin", "Ana Admin"], ["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["sub", "Subi Crew"]] as const) await signIn(who, name);
  await owner.service.create({ data: { id: P.foreignSvc, companyId: F.otherCompany, name: "Other clean", slug: "other-clean" } });
  await owner.customer.createMany({
    data: [
      { id: P.customer, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 333 0001" },
      { id: P.dup, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva (old)", phone: "0917 333 0002" },
      { id: P.customerB, companyId: F.company, cityId: F.cityB, name: "Bea Bautista", phone: "0917 333 0003" },
      { id: P.foreign, companyId: F.otherCompany, cityId: F.otherCity, name: "Olga Other", phone: "0917 333 0004" },
    ],
  });
  await owner.address.createMany({
    data: [
      { id: P.addr, companyId: F.company, cityId: F.cityA, customerId: P.customer, label: "Home", line1: "12 Mabini St", postcode: "6000" },
      { id: P.addrDup, companyId: F.company, cityId: F.cityA, customerId: P.dup, label: "Home", line1: "12 Mabini St", postcode: "6000" },
      { id: P.addrB, companyId: F.company, cityId: F.cityB, customerId: P.customerB, line1: "1 Bonifacio St", postcode: "7000" },
      { id: P.addrForeign, companyId: F.otherCompany, cityId: F.otherCity, customerId: P.foreign, line1: "9 Elsewhere Rd", postcode: "9000" },
    ],
  });
  await owner.priceItem.createMany({
    data: [
      { id: P.regular, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", sizeLabel: "2 bedroom", unitPriceMinor: 250_000 },
      { id: P.oven, companyId: F.company, serviceId: F.svcRegular, name: "Oven add-on", unitPriceMinor: 45_050, kind: "ADDON" },
    ],
  });
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("POST /invoices from a job with an accepted quote", () => {
  let jobId: string;
  let quoteId: string;
  let invoiceId: string;

  beforeAll(async () => {
    ({ jobId, quoteId } = await doneJob({ discount: 12_345 }));
  });

  it("copies the quote line for line; totals equal the quote and computeInvoiceTotals; the database assigns the number", async () => {
    const r = await post("mgrA", "/invoices", { jobId }).expect(201);
    invoiceId = r.body.id;
    expect(InvoiceDetailSchema.strict().parse(r.body)).toBeTruthy();
    const quote = await owner.quote.findUniqueOrThrow({ where: { id: quoteId } });
    const qLines = quote.lines as Array<{ priceItemId: string | null; description: string; qty: number; unitPriceMinor: number; totalMinor: number }>;
    expect(r.body).toMatchObject({
      status: "DRAFT", jobId, quoteId, customerId: P.customer, cityId: F.cityA, currency: "PHP", vatRateBps: 1200,
      subtotalMinor: quote.subtotalMinor, discountMinor: 12_345, discountReason: REASON, taxMinor: quote.taxMinor, totalMinor: quote.totalMinor,
      paidMinor: 0, amountDueMinor: quote.totalMinor, creditMinor: 0, issuedAt: null, dueAt: null, isOverdue: false, payments: [],
    });
    expect(r.body.number).toMatch(/^INV-\d{6}$/);
    expect(r.body.lines.map((l: Record<string, unknown>) => [l.sort, l.priceItemId, l.description, l.quantity, l.unitPriceMinor, l.lineTotalMinor])).toEqual(
      qLines.map((l, i) => [i, l.priceItemId, l.description, l.qty, l.unitPriceMinor, l.totalMinor]),
    );
    const t = computeInvoiceTotals({ lines: r.body.lines, discountMinor: r.body.discountMinor, vatRateBps: r.body.vatRateBps });
    expect([t.subtotalMinor, t.taxMinor, t.totalMinor]).toEqual([r.body.subtotalMinor, r.body.taxMinor, r.body.totalMinor]);
    for (const v of [r.body.subtotalMinor, r.body.taxMinor, r.body.totalMinor]) expect(Number.isSafeInteger(v)).toBe(true);
    expect(await owner.auditLog.count({ where: { entity: "invoice", entityId: invoiceId, action: "CREATE", actorId: F.mgrA } })).toBe(1);
  });

  it("GET /invoices/:id returns the same detail", async () => {
    const r = await get("mgrA", `/invoices/${invoiceId}`).expect(200);
    expect(r.body.id).toBe(invoiceId);
    expect(r.body.lines).toHaveLength(3);
  });

  it("a second generation is 409 job_has_invoice naming the live invoice", async () => {
    const r = await post("admin", "/invoices", { jobId }).expect(409);
    expect(r.body).toMatchObject({ code: "job_has_invoice", invoiceId });
    expect(await owner.invoice.count({ where: { jobId } })).toBe(1);
  });

  it("lines or a discount for a quoted job are 422 invoice_lines_from_quote", async () => {
    const other = await doneJob();
    expect((await post("mgrA", "/invoices", { jobId: other.jobId, lines: [{ description: "x", unitPriceMinor: 1, qty: 1 }] }).expect(422)).body.code).toBe("invoice_lines_from_quote");
    expect(await owner.invoice.count({ where: { jobId: other.jobId } })).toBe(0);
  });

  it("a number sent by the client is refused by the schema (the database assigns it)", async () => {
    const other = await doneJob();
    await post("mgrA", "/invoices", { jobId: other.jobId, number: "INV-999999" }).expect(400);
    await post("mgrA", "/invoices", { jobId: other.jobId, totalMinor: 1 }).expect(400);
  });
});

describe("POST /invoices for a job without a quote", () => {
  let jobId: string;
  beforeAll(async () => {
    jobId = await doneJobWithoutQuote(F.company, F.cityA, F.svcRegular, P.customer, P.addr);
  });

  it("no lines is 422 job_has_no_quote", async () => {
    expect((await post("mgrA", "/invoices", { jobId }).expect(422)).body.code).toBe("job_has_no_quote");
  });
  it("a discount without its reason is 422; a price on a price-list line is refused by the schema", async () => {
    expect((await post("mgrA", "/invoices", { jobId, lines: [{ priceItemId: P.regular, qty: 1 }], discountMinor: 100 }).expect(422)).body.code).toBe("discount_reason_required");
    await post("mgrA", "/invoices", { jobId, lines: [{ priceItemId: P.regular, qty: 1, unitPriceMinor: 1 }] }).expect(400);
  });
  it("a discount above the subtotal is 422 amount_invalid", async () => {
    expect((await post("mgrA", "/invoices", { jobId, lines: [{ description: "Oven", unitPriceMinor: 100, qty: 1 }], discountMinor: 101, discountReason: REASON }).expect(422)).body.code).toBe("amount_invalid");
  });
  it("manager lines: the list price is read by the server, totals from computeInvoiceTotals", async () => {
    const r = await post("mgrA", "/invoices", { jobId, lines: [{ priceItemId: P.regular, qty: 3 }, { description: "Extra hour", unitPriceMinor: 41_667, qty: 2 }], discountMinor: 7_777, discountReason: REASON }).expect(201);
    const t = computeInvoiceTotals({ lines: [{ quantity: 3, unitPriceMinor: 250_000 }, { quantity: 2, unitPriceMinor: 41_667 }], discountMinor: 7_777 });
    expect(r.body).toMatchObject({ quoteId: null, subtotalMinor: t.subtotalMinor, taxMinor: t.taxMinor, totalMinor: t.totalMinor, discountReason: REASON });
    expect(r.body.lines[0]).toMatchObject({ priceItemId: P.regular, description: "Regular clean (2 bedroom)", unitPriceMinor: 250_000, lineTotalMinor: 750_000 });
  });
});

describe("jobs that cannot be invoiced, and scope", () => {
  it("a job that is not DONE is 409 job_not_done", async () => {
    const { jobId } = await booked();
    expect((await post("mgrA", "/invoices", { jobId }).expect(409)).body.code).toBe("job_not_done");
  });
  it("another city's job is 404 for a manager (the same answer as an unknown id); the admin may", async () => {
    const jobB = await doneJobWithoutQuote(F.company, F.cityB, F.svcRegular, P.customerB, P.addrB);
    const lines = [{ description: "Deep clean", unitPriceMinor: 300_000, qty: 1 }];
    const unknown = await post("mgrA", "/invoices", { jobId: id("99", 1), lines }).expect(404);
    const other = await post("mgrA", "/invoices", { jobId: jobB, lines }).expect(404);
    expect(other.body).toMatchObject({ code: unknown.body.code, detail: unknown.body.detail });
    await post("mgrB", "/invoices", { jobId: jobB, lines }).expect(201);
  });
  it("another company's job is 404 even for an admin", async () => {
    const jobX = await doneJobWithoutQuote(F.otherCompany, F.otherCity, P.foreignSvc, P.foreign, P.addrForeign);
    expect((await post("admin", "/invoices", { jobId: jobX, lines: [{ description: "x", unitPriceMinor: 1, qty: 1 }] }).expect(404)).body.code).toBe("not_found");
  });
  it("a manager never reads, sends or voids another city's invoice (404), nor lists it, whatever cityId says", async () => {
    const mine = (await get("mgrA", "/invoices?pageSize=100").expect(200)).body;
    expect(paged(InvoiceSchema).parse(mine)).toBeTruthy();
    const invA = mine.items[0].id as string;
    expect(mine.items.every((i: { cityId: string }) => i.cityId === F.cityA)).toBe(true);
    await get("mgrB", `/invoices/${invA}`).expect(404);
    await post("mgrB", `/invoices/${invA}/send`, {}).expect(404);
    await post("mgrB", `/invoices/${invA}/void`, { reason: "Not mine to void" }).expect(404);
    const sneaky = (await get("mgrB", `/invoices?cityId=${F.cityA}`).expect(200)).body;
    expect(sneaky).toEqual({ items: [], total: 0 });
    const adminAll = (await get("admin", "/invoices?pageSize=100").expect(200)).body;
    expect(adminAll.items.some((i: { cityId: string }) => i.cityId === F.cityB)).toBe(true);
  });
  it.each(["staff1", "sub"])("%s gets 403 on every route, and the database shows them no invoice", async (who) => {
    const anyId = (await owner.invoice.findFirstOrThrow({ where: { companyId: F.company } })).id;
    await get(who, "/invoices").expect(403);
    await get(who, `/invoices/${anyId}`).expect(403);
    await post(who, "/invoices", { jobId: id("99", 2) }).expect(403);
    await post(who, `/invoices/${anyId}/send`, {}).expect(403);
    await post(who, `/invoices/${anyId}/void`, { reason: "Trying it" }).expect(403);
    const role = who === "sub" ? "SUBCONTRACTOR" : "STAFF";
    const userId = who === "sub" ? F.sub : F.staffA1;
    const counts = await db.run(ctx(userId, role), (tx) => Promise.all([tx.invoice.count(), tx.invoiceLine.count(), tx.payment.count()]));
    expect(counts).toEqual([0, 0, 0]);
  });
  it("no route deletes an invoice", async () => {
    const anyId = (await owner.invoice.findFirstOrThrow({ where: { companyId: F.company } })).id;
    await http().delete(`/invoices/${anyId}`).set(as("admin")).expect(404);
  });
});

describe("deposit carried from the quote", () => {
  let jobId: string;
  let quoteId: string;
  let depositId: string;
  let deposit: number;
  let total: number;
  let invoiceId: string;

  beforeAll(async () => {
    ({ jobId, quoteId } = await doneJob());
    const q = await owner.quote.findUniqueOrThrow({ where: { id: quoteId } });
    total = q.totalMinor;
    deposit = bpsOfMinor(total, QUOTE_DEPOSIT_BPS);
    depositId = (await owner.payment.create({ data: { companyId: F.company, cityId: F.cityA, quoteId, kind: "DEPOSIT", status: "SUCCEEDED", method: "CARD", amountMinor: deposit, paidAt: new Date() } })).id;
    await owner.payment.create({ data: { companyId: F.company, cityId: F.cityA, quoteId, kind: "DEPOSIT", status: "FAILED", method: "CARD", amountMinor: deposit } });
  });

  it("a CITY_MANAGER's invoice carries the deposit in the same transaction: paid, amount due, payment attached", async () => {
    const r = await post("mgrA", "/invoices", { jobId }).expect(201);
    invoiceId = r.body.id;
    expect(r.body).toMatchObject({ status: "DRAFT", paidMinor: deposit, amountDueMinor: total - deposit, creditMinor: 0 });
    expect(r.body.payments).toEqual([expect.objectContaining({ id: depositId, kind: "DEPOSIT", invoiceId, quoteId, amountMinor: deposit })]);
    expect((await owner.payment.findUniqueOrThrow({ where: { id: depositId } })).invoiceId).toBe(invoiceId);
    expect(await owner.payment.count({ where: { quoteId, invoiceId: null, status: "FAILED" } })).toBe(1);
    expect(JSON.stringify(r.body)).not.toMatch(/providerRef|providerEventId/);
  });
  it("the manager's session is restored after the carry: the audit row names the manager", async () => {
    expect(await owner.auditLog.count({ where: { entity: "invoice", entityId: invoiceId, action: "CREATE", actorId: F.mgrA } })).toBe(1);
  });
  it("sending moves it straight to PART_PAID; voiding is 409 invoice_has_payments", async () => {
    expect((await post("mgrA", `/invoices/${invoiceId}/send`, {}).expect(200)).body.status).toBe("PART_PAID");
    expect((await post("mgrA", `/invoices/${invoiceId}/void`, { reason: "Wrong customer" }).expect(409)).body).toMatchObject({ code: "invoice_has_payments", invoiceStatus: "PART_PAID" });
  });
  it("a draft carrying a deposit cannot be voided either", async () => {
    const j = await doneJob();
    await owner.payment.create({ data: { companyId: F.company, cityId: F.cityA, quoteId: j.quoteId, kind: "DEPOSIT", status: "SUCCEEDED", method: "CARD", amountMinor: 1_000, paidAt: new Date() } });
    const inv = await post("admin", "/invoices", { jobId: j.jobId }).expect(201);
    expect((await post("admin", `/invoices/${inv.body.id}/void`, { reason: "Wrong customer" }).expect(409)).body.code).toBe("invoice_has_payments");
  });
  it("rule 3 still holds: the job cannot be PAID without a successful payment of its own", async () => {
    const j = await doneJob();
    await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201);
    const err = await db.run(ctx(F.admin, "ADMIN", []), (tx) => tx.job.update({ where: { id: j.jobId }, data: { status: "PAID" } })).catch((e: unknown) => e);
    expect(mapDatabaseError(err)).toMatchObject({ code: "job_payment_missing" });
  });
});

describe("app_carry_deposits: the carry runs on the caller's own session (SEC-41, SEC-42)", () => {
  const carry = (c: ReturnType<typeof ctx>, invoiceId: string) =>
    db.run(c, async (tx) => Number((await tx.$queryRaw<Array<{ n: number }>>`SELECT app_carry_deposits(${invoiceId}::uuid) AS n`)[0]!.n));
  const deposit = (quoteId: string, status: "SUCCEEDED" | "PENDING" | "FAILED", amountMinor = 2_000) =>
    owner.payment.create({ data: { companyId: F.company, cityId: F.cityA, quoteId, kind: "DEPOSIT", status, method: "CARD", amountMinor, ...(status === "SUCCEEDED" ? { paidAt: new Date() } : {}) } });

  it("an ADMIN's invoice carries the deposit the same way", async () => {
    const j = await doneJob();
    const d = await deposit(j.quoteId, "SUCCEEDED", 3_000);
    const r = await post("admin", "/invoices", { jobId: j.jobId }).expect(201);
    expect(r.body).toMatchObject({ status: "DRAFT", paidMinor: 3_000 });
    expect((await owner.payment.findUniqueOrThrow({ where: { id: d.id } })).invoiceId).toBe(r.body.id);
  });

  it("a manager of another city (or a staff member) cannot carry: the same 404 as an unknown invoice, nothing moves", async () => {
    const j = await doneJob();
    const inv = (await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201)).body;
    expect(inv.paidMinor).toBe(0);
    const d = await deposit(j.quoteId, "SUCCEEDED"); // arrives after the invoice was made
    for (const c of [ctx(F.mgrB, "CITY_MANAGER", [F.cityB]), ctx(F.staffA1, "STAFF")]) {
      const err = await carry(c, inv.id).catch((e: unknown) => e);
      expect(mapDatabaseError(err)).toEqual({ status: 404, title: "Not Found", detail: "The record does not exist or you cannot access it.", code: "not_found" });
    }
    const unknownErr = await carry(ctx(F.mgrB, "CITY_MANAGER", [F.cityB]), id("99", 9)).catch((e: unknown) => e);
    expect(mapDatabaseError(unknownErr)?.code).toBe("not_found");
    expect((await owner.payment.findUniqueOrThrow({ where: { id: d.id } })).invoiceId).toBeNull();
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: inv.id } })).paidMinor).toBe(0);
    // The manager of the invoice's city may; the function sets paidMinor itself.
    expect(await carry(ctx(F.mgrA, "CITY_MANAGER"), inv.id)).toBe(1);
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: inv.id } })).paidMinor).toBe(2_000);
    // A second carry onto an invoice that now shows money paid is refused (23514) and maps to 409 state_conflict.
    const again = await carry(ctx(F.mgrA, "CITY_MANAGER"), inv.id).catch((e: unknown) => e);
    expect(mapDatabaseError(again)).toMatchObject({ status: 409, code: "state_conflict" });
  });

  it("a PENDING deposit is carried but paidMinor stays 0 until it succeeds", async () => {
    const j = await doneJob();
    const total = (await owner.quote.findUniqueOrThrow({ where: { id: j.quoteId } })).totalMinor;
    const d = await deposit(j.quoteId, "PENDING");
    const r = await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201);
    expect(r.body).toMatchObject({ status: "DRAFT", paidMinor: 0, amountDueMinor: total });
    expect(r.body.payments).toEqual([expect.objectContaining({ id: d.id, status: "PENDING", invoiceId: r.body.id })]);
    // Calling it again with only PENDING ones carried is a no-op.
    expect(await carry(ctx(F.mgrA, "CITY_MANAGER"), r.body.id)).toBe(0);
  });

  it("a FAILED deposit is never carried, by the API or by a direct call", async () => {
    const j = await doneJob();
    const d = await deposit(j.quoteId, "FAILED");
    const r = await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201);
    expect(r.body).toMatchObject({ paidMinor: 0, payments: [] });
    expect(await carry(ctx(F.admin, "ADMIN", []), r.body.id)).toBe(0);
    expect((await owner.payment.findUniqueOrThrow({ where: { id: d.id } })).invoiceId).toBeNull();
    // The database refuses it even for an ADMIN writing the payment directly. Since SEC-51 every direct UPDATE of a CARD row is refused (42501), which
    // the API shows as 404 not_found (before SEC-51 payments_guard answered 409 payment_state_conflict, SEC-42).
    const err = await db.run(ctx(F.admin, "ADMIN", []), (tx) => tx.payment.update({ where: { id: d.id }, data: { invoiceId: r.body.id } })).catch((e: unknown) => e);
    expect(mapDatabaseError(err)).toMatchObject({ status: 404, code: "not_found" });
    expect((await owner.payment.findUniqueOrThrow({ where: { id: d.id } })).invoiceId).toBeNull();
  });

  it("repeat create: a second POST is 409 job_has_invoice and moves nothing; void then create again is clean", async () => {
    const j = await doneJob();
    const d = await deposit(j.quoteId, "SUCCEEDED");
    const first = (await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201)).body;
    expect(first.paidMinor).toBe(2_000);
    expect((await post("mgrA", "/invoices", { jobId: j.jobId }).expect(409)).body.code).toBe("job_has_invoice");
    expect((await owner.payment.findUniqueOrThrow({ where: { id: d.id } })).invoiceId).toBe(first.id);

    const k = await doneJob();
    await post("mgrA", "/invoices", { jobId: k.jobId }).expect(201).then((r) => post("mgrA", `/invoices/${r.body.id}/void`, { reason: "Wrong customer" }).expect(200));
    const again = await post("mgrA", "/invoices", { jobId: k.jobId }).expect(201);
    expect(again.body).toMatchObject({ status: "DRAFT", paidMinor: 0, payments: [] });
  });
});

describe("send and void", () => {
  let invoiceId: string;
  let jobId: string;

  beforeAll(async () => {
    ({ jobId } = await doneJob());
    invoiceId = (await post("mgrA", "/invoices", { jobId }).expect(201)).body.id;
  });

  it("DRAFT -> SENT stamps issuedAt and sets dueAt = issuedAt + dueInDays; audited", async () => {
    const r = await post("mgrA", `/invoices/${invoiceId}/send`, { dueInDays: 14 }).expect(200);
    expect(r.body.status).toBe("SENT");
    expect(new Date(r.body.dueAt).getTime() - new Date(r.body.issuedAt).getTime()).toBe(14 * 86_400_000);
    expect(await owner.auditLog.count({ where: { entity: "invoice", entityId: invoiceId, action: "UPDATE", actorId: F.mgrA } })).toBe(1);
  });
  it("a second send is 409 invoice_invalid_transition and changes nothing", async () => {
    const before = await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect((await post("mgrA", `/invoices/${invoiceId}/send`, { dueInDays: 1 }).expect(409)).body).toMatchObject({ code: "invoice_invalid_transition", invoiceStatus: "SENT" });
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).dueAt).toEqual(before.dueAt);
  });
  it("dueInDays 0 is due on receipt (dueAt = issuedAt) and is overdue right after", async () => {
    const j = await doneJob();
    const inv = (await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201)).body.id;
    const r = await post("mgrA", `/invoices/${inv}/send`, { dueInDays: 0 }).expect(200);
    expect(r.body.dueAt).toBe(r.body.issuedAt);
    await new Promise((res) => setTimeout(res, 5));
    const overdue = (await get("mgrA", "/invoices?overdue=true&pageSize=100").expect(200)).body;
    expect(overdue.items.map((i: { id: string }) => i.id)).toContain(inv);
    expect(overdue.items.every((i: { isOverdue: boolean }) => i.isOverdue)).toBe(true);
    const notOverdue = (await get("mgrA", "/invoices?overdue=false&pageSize=100").expect(200)).body;
    expect(notOverdue.items.map((i: { id: string }) => i.id)).not.toContain(inv);
  });
  it("dueInDays outside 0..90 or an unknown field is 400", async () => {
    await post("mgrA", `/invoices/${invoiceId}/send`, { dueInDays: 91 }).expect(400);
    await post("mgrA", `/invoices/${invoiceId}/send`, { dueInDays: 7, issuedAt: "2020-01-01T00:00:00Z" }).expect(400);
  });
  it("the database freezes a sent invoice: lines and totals cannot change (409 invoice_frozen)", async () => {
    const asMgr = (work: Parameters<typeof db.run>[1]) => db.run(ctx(F.mgrA, "CITY_MANAGER"), work).catch((e: unknown) => e);
    const line = await owner.invoiceLine.findFirstOrThrow({ where: { invoiceId } });
    for (const err of [
      await asMgr((tx) => tx.invoiceLine.update({ where: { id: line.id }, data: { description: "Changed" } })),
      await asMgr((tx) => tx.invoice.update({ where: { id: invoiceId }, data: { dueAt: new Date("2030-01-01T00:00:00Z") } })),
      await asMgr((tx) => tx.invoice.update({ where: { id: invoiceId }, data: { customerId: P.dup } })),
      await asMgr((tx) => tx.invoiceLine.create({ data: { companyId: F.company, cityId: F.cityA, invoiceId, description: "Sneaked", unitPriceMinor: 1, lineTotalMinor: 1, sort: 99 } })),
    ]) expect(mapDatabaseError(err)).toMatchObject({ status: 409, code: "invoice_frozen" });
  });
  it("void: a reason is required (3..500, NUL-safe), then SENT -> VOID, audited with the reason; VOID is final", async () => {
    await post("mgrA", `/invoices/${invoiceId}/void`, {}).expect(400);
    await post("mgrA", `/invoices/${invoiceId}/void`, { reason: "  ab " }).expect(400);
    await post("mgrA", `/invoices/${invoiceId}/void`, { reason: "x".repeat(501) }).expect(400);
    expect((await post("mgrA", `/invoices/${invoiceId}/void`, { reason: "Wrong\u0000customer" }).expect(400)).body.code).toBe("validation_failed");
    const r = await post("mgrA", `/invoices/${invoiceId}/void`, { reason: "  Billed the wrong customer  " }).expect(200);
    expect(r.body).toMatchObject({ status: "VOID", voidReason: "Billed the wrong customer" });
    expect(r.body.voidedAt).not.toBeNull();
    expect(await owner.auditLog.count({ where: { entity: "invoice", entityId: invoiceId, reason: "Billed the wrong customer" } })).toBe(1);
    expect((await post("mgrA", `/invoices/${invoiceId}/void`, { reason: "Again" }).expect(409)).body.code).toBe("invoice_invalid_transition");
    expect((await post("mgrA", `/invoices/${invoiceId}/send`, {}).expect(409)).body.code).toBe("invoice_invalid_transition");
  });
  it("a draft can be voided too, and a voided job can be invoiced again with a new number", async () => {
    const j = await doneJob();
    const first = (await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201)).body;
    await post("mgrA", `/invoices/${first.id}/void`, { reason: "Generated by mistake" }).expect(200);
    const second = (await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201)).body;
    expect(second.number).not.toBe(first.number);
    const listed = (await get("mgrA", `/invoices?jobId=${j.jobId}`).expect(200)).body;
    expect(listed.items.map((i: { status: string }) => i.status).sort()).toEqual(["DRAFT", "VOID"]);
    expect((await get("mgrA", `/invoices?jobId=${j.jobId}&status=VOID`).expect(200)).body.total).toBe(1);
  });
});

describe("concurrency", () => {
  it("concurrent creates for different jobs get distinct, consecutive numbers", async () => {
    const jobs = [];
    for (let i = 0; i < 5; i++) jobs.push((await doneJob()).jobId);
    const res = await Promise.all(jobs.map((jobId, i) => post(i % 2 ? "admin" : "mgrA", "/invoices", { jobId })));
    expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const nums = res.map((r) => Number(String(r.body.number).slice(4))).sort((a, b) => a - b);
    expect(new Set(nums).size).toBe(5);
    expect(nums[4]! - nums[0]!).toBe(4);
  });
  it("concurrent creates for the SAME job: exactly one wins, the other is 409 job_has_invoice", async () => {
    const { jobId } = await doneJob();
    const res = await Promise.all([post("mgrA", "/invoices", { jobId }), post("admin", "/invoices", { jobId }), post("mgrA", "/invoices", { jobId })]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    for (const r of res.filter((x) => x.status === 409)) expect(r.body.code).toBe("job_has_invoice");
    expect(await owner.invoice.count({ where: { jobId } })).toBe(1);
  });
});

describe("database backstops", () => {
  it("a paid amount that does not match the payments fails at COMMIT and is a 500 without detail", async () => {
    const jobId = await doneJobWithoutQuote(F.company, F.cityA, F.svcRegular, P.customer, P.addr);
    const err = await db
      .run(ctx(F.admin, "ADMIN", []), (tx) => tx.invoice.create({ data: { companyId: F.company, cityId: F.cityA, customerId: P.customer, jobId, subtotalMinor: 0, totalMinor: 0, paidMinor: 10 } }))
      .catch((e: unknown) => e);
    expect(mapDatabaseError(err)).toMatchObject({ status: 500, code: "internal_error", detail: "Something went wrong on our side." });
    expect(await owner.invoice.count({ where: { jobId } })).toBe(0);
  });
});

describe("customer merge", () => {
  it("re-points a sent invoice of the duplicate to the survivor", async () => {
    const j = await doneJob({ customerId: P.dup, addressId: P.addrDup });
    const inv = (await post("mgrA", "/invoices", { jobId: j.jobId }).expect(201)).body.id;
    await post("mgrA", `/invoices/${inv}/send`, {}).expect(200);
    await post("mgrA", "/customers/merge", { survivorId: P.customer, duplicateId: P.dup, reason: "Same person, two records" }).expect(200);
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: inv } })).customerId).toBe(P.customer);
    const r = await get("mgrA", `/invoices?customerId=${P.customer}&pageSize=100`).expect(200);
    expect(r.body.items.map((i: { id: string }) => i.id)).toContain(inv);
  });
});
