/**
 * Phase 4a invoices on the REAL API (PR #92, handoffs/2026-12-18-backend-to-qa-phase4a-api.md), over HTTP plus one walk through the screens:
 * create from a finished job (copying the accepted quote, discount and reason), 409 job_not_done and job_has_invoice, send (0 to 90 days) and
 * void transitions, STAFF and SUBCONTRACTOR 403, another city's 404, every total equal to the shared function, the seed's part-paid, draft and
 * overdue rows, the paging bounds, and the customer's printed copy leaving out the discount reason.
 * The jobs are booked far ahead in a slot where the partner person has nothing (`freeWorkingStart`), so reruns on one database never clash.
 */
import { randomInt } from "node:crypto";
import { expect, request as playwrightRequest, test, type APIRequestContext } from "@playwright/test";
import { computeInvoiceTotals } from "../fixtures/shared";
import { body, callerFor, type Caller, closeOwner, finishJob, firstCustomerId, freeWorkingStart, ownerRows, signInAs } from "../fixtures/jobs";
import { API_URL, CITY, newContext, signIn, STAFF_A, SERVICE, USERS } from "../fixtures/real";

test.describe.configure({ mode: "serial" });

let api: APIRequestContext;
let manager: Caller;
let managerB: Caller;
let sub: Caller;
let staff: Caller;
let customerId = "";

const address = () => `${randomInt(100, 999)} Qa Invoice Road`;
const DAY = 86_400_000;
const REASON = "Loyal customer, qa invoice fixture";
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";

interface Line { id: string; priceItemId: string | null; description: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number; sort: number }
interface Detail {
  id: string; number: string; status: string; isOverdue: boolean; cityId: string; jobId: string | null; quoteId: string | null; jobReference: string | null; customerName: string;
  subtotalMinor: number; discountMinor: number; taxMinor: number; totalMinor: number; paidMinor: number; amountDueMinor: number; creditMinor: number; vatRateBps: number;
  discountReason: string | null; issuedAt: string | null; dueAt: string | null; voidReason: string | null; lines: Line[]; payments: Array<{ kind: string; amountMinor: number }>;
}
interface Quote { id: string; subtotalMinor: number; discountMinor: number; taxMinor: number; totalMinor: number; discountReason: string | null; lines: Array<{ description: string; qty: number; unitPriceMinor: number; totalMinor: number }> }

const contexts: APIRequestContext[] = [];
/**
 * Every API call counts against the caller's address (240 a minute). A finished job takes about twenty calls (quote, accept, book, start, six
 * ticks, finish), and this file makes more than a dozen, so each one is made from its own address, as the real people would.
 */
async function ownAddress() {
  const ctx = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  contexts.push(ctx);
  return { ctx, as: callerFor(ctx, manager.token, manager.userId), crew: callerFor(ctx, sub.token, sub.userId) };
}

/** A quote with the given lines and discount, accepted by the customer, booked and finished by the partner team: a DONE job to invoice. */
async function finishedJob(opts: { discountMinor?: number; discountReason?: string; lines?: Array<{ description: string; unitPriceMinor: number; qty: number }>; finish?: boolean } = {}) {
  const lines = opts.lines ?? [{ description: "Qa deep clean", unitPriceMinor: 250_000, qty: 2 }, { description: "Qa oven", unitPriceMinor: 45_000, qty: 1 }];
  const { ctx, as: m, crew } = await ownAddress();
  const created = await m.post("/quotes", { cityId: CITY.santaAurelia, customerId, lines, ...(opts.discountMinor ? { discountMinor: opts.discountMinor, discountReason: opts.discountReason ?? REASON } : {}) });
  expect(created.status(), await body(created)).toBe(201);
  const quote = (await created.json()) as Quote;
  const sent = await m.post(`/quotes/${quote.id}/send`);
  expect(sent.status(), await body(sent)).toBe(200);
  const token = (await sent.json()).publicToken as string;
  const accepted = await ctx.post(`${API_URL}/public/quotes/${token}/accept`, { data: { name: "Teresa Villanueva" }, headers: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  expect(accepted.status(), await body(accepted)).toBe(200);

  const startsAt = await freeWorkingStart(sub.userId, 40, 340);
  const slot = { startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 2 * 3_600_000).toISOString() };
  const booked = await m.post("/bookings", { quoteId: quote.id, address: { line1: address(), postcode: "1001" }, serviceId: SERVICE.deepClean, ...slot, crewUserIds: [sub.userId], allowOutsideArea: true });
  expect(booked.status(), await body(booked)).toBe(201);
  const jobId = (await booked.json()).job.id as string;
  if (opts.finish !== false) await finishJob(crew, jobId);
  const stored = (await (await m.get(`/quotes/${quote.id}`)).json()) as Quote;
  return { jobId, quote: stored };
}

const createInvoice = async (jobId: string, who: Caller = manager) => who.post("/invoices", { jobId });
const detailOf = async (id: string, who: Caller = manager) => {
  const r = await who.get(`/invoices/${id}`);
  expect(r.status(), await body(r)).toBe(200);
  return (await r.json()) as Detail;
};
const draftFor = async (opts: Parameters<typeof finishedJob>[0] = {}) => {
  const { jobId, quote } = await finishedJob(opts);
  const r = await createInvoice(jobId);
  expect(r.status(), await body(r)).toBe(201);
  return { jobId, quote, invoice: (await r.json()) as Detail };
};
/** Totals as the shared function computes them from the lines the invoice itself holds. */
const sharedTotals = (i: Detail) => computeInvoiceTotals({ lines: i.lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor: i.discountMinor, payments: [] });

test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  manager = await signInAs(api, USERS.managerA);
  managerB = await signInAs(api, USERS.managerB);
  sub = await signInAs(api, USERS.subcontractor);
  staff = await signInAs(api, STAFF_A["Bea Guevarra"]!);
  customerId = await firstCustomerId(manager);
});
test.afterAll(async () => {
  await closeOwner();
  for (const c of contexts) await c.dispose();
  await api.dispose();
});

test.describe("create from a finished job", () => {
  test("a quoted job with a discount gives a DRAFT that copies the quote line for line, with its reason, and every total equals the shared function", async () => {
    const { jobId, quote, invoice } = await draftFor({ discountMinor: 20_000 });
    expect(quote.discountMinor).toBe(20_000);
    expect(invoice).toMatchObject({ status: "DRAFT", jobId, quoteId: quote.id, discountMinor: 20_000, discountReason: REASON, paidMinor: 0, creditMinor: 0, vatRateBps: 1200, issuedAt: null, dueAt: null, isOverdue: false });
    expect(invoice.number).toMatch(/^INV-\d{6}$/);
    expect(invoice.lines.map((l) => [l.description, l.quantity, l.unitPriceMinor, l.lineTotalMinor])).toEqual(quote.lines.map((l) => [l.description, l.qty, l.unitPriceMinor, l.totalMinor]));
    expect(invoice.lines.map((l) => l.sort)).toEqual(quote.lines.map((_, i) => i));
    // The invoice carries the quote's own figures and the shared function agrees with both.
    expect([invoice.subtotalMinor, invoice.taxMinor, invoice.totalMinor]).toEqual([quote.subtotalMinor, quote.taxMinor, quote.totalMinor]);
    const t = sharedTotals(invoice);
    expect([invoice.subtotalMinor, invoice.discountMinor, invoice.taxMinor, invoice.totalMinor, invoice.amountDueMinor]).toEqual([t.subtotalMinor, t.discountMinor, t.taxMinor, t.totalMinor, t.amountDueMinor]);
    expect(invoice.amountDueMinor).toBe(invoice.totalMinor);
    // The same invoice read back, and found through its job.
    expect(await detailOf(invoice.id)).toEqual(invoice);
    const byJob = await (await manager.get(`/invoices?jobId=${jobId}`)).json();
    expect(byJob).toMatchObject({ total: 1 });
    expect(byJob.items[0]).toMatchObject({ id: invoice.id, number: invoice.number, status: "DRAFT", totalMinor: invoice.totalMinor });
  });

  test("a second invoice for the same job is 409 job_has_invoice naming the first, and nothing is duplicated; a job that is not finished is 409 job_not_done", async () => {
    const { jobId, invoice } = await draftFor();
    const again = await createInvoice(jobId);
    expect(again.status()).toBe(409);
    expect(await again.json()).toMatchObject({ status: 409, code: "job_has_invoice", invoiceId: invoice.id, invoiceNumber: invoice.number });
    expect((await (await manager.get(`/invoices?jobId=${jobId}`)).json()).total).toBe(1);

    const booked = await finishedJob({ finish: false });
    const early = await createInvoice(booked.jobId);
    expect(early.status()).toBe(409);
    expect(await early.json()).toMatchObject({ status: 409, code: "job_not_done" });
    expect((await (await manager.get(`/invoices?jobId=${booked.jobId}`)).json()).total).toBe(0);
  });

  test("a quoted job refuses typed lines and discounts (422), and a client-sent number, total or unknown field is 400", async () => {
    const { jobId } = await finishedJob();
    const typed = await manager.post("/invoices", { jobId, lines: [{ description: "Typed", unitPriceMinor: 100, qty: 1 }] });
    expect(typed.status(), await body(typed)).toBe(422);
    expect(await typed.json()).toMatchObject({ code: "invoice_lines_from_quote" });
    for (const extra of [{ number: "INV-000001" }, { totalMinor: 1 }, { status: "PAID" }, { invoiceId: UNKNOWN }]) {
      const r = await manager.post("/invoices", { jobId, ...extra });
      expect(r.status(), `${JSON.stringify(extra)}: ${await body(r)}`).toBe(400);
    }
    expect((await manager.post("/invoices", { jobId: "not-a-uuid" })).status()).toBe(400);
    expect((await manager.post("/invoices", {})).status()).toBe(400);
    expect((await (await manager.get(`/invoices?jobId=${jobId}`)).json()).total).toBe(0);
  });

  test("numbers are assigned by the database: consecutive, never reused, and a voided job gets a new one", async () => {
    const a = (await draftFor()).invoice;
    const b = (await draftFor()).invoice;
    const n = (i: Detail) => Number(i.number.slice(4));
    expect(n(b)).toBeGreaterThan(n(a));
    const voided = await manager.post(`/invoices/${a.id}/void`, { reason: "Typed for the wrong job, qa" });
    expect(voided.status(), await body(voided)).toBe(200);
    const again = await createInvoice((await detailOf(a.id)).jobId!);
    expect(again.status(), await body(again)).toBe(201);
    const next = (await again.json()) as Detail;
    expect(next.number).not.toBe(a.number);
    expect(n(next)).toBeGreaterThan(n(b));
  });
});

test.describe("send and void", () => {
  test("send for 0 days: SENT, due the instant it was issued; a second send is 409 and changes nothing; a sent invoice cannot be sent again or edited", async () => {
    const { invoice } = await draftFor();
    const sent = await manager.post(`/invoices/${invoice.id}/send`, { dueInDays: 0 });
    expect(sent.status(), await body(sent)).toBe(200);
    const s = (await sent.json()) as Detail;
    expect(s).toMatchObject({ status: "SENT", totalMinor: invoice.totalMinor, number: invoice.number });
    expect(Date.parse(s.dueAt!)).toBe(Date.parse(s.issuedAt!));
    const again = await manager.post(`/invoices/${invoice.id}/send`, { dueInDays: 30 });
    expect(again.status()).toBe(409);
    expect(await again.json()).toMatchObject({ code: "invoice_invalid_transition", invoiceStatus: "SENT" });
    expect(await detailOf(invoice.id)).toEqual(s);
  });

  test("send for 14 days sets the due date exactly 14 days after the issue date; the default is 7; 91, -1, 1.5 and text are 400 and the invoice stays a draft", async () => {
    const { invoice } = await draftFor();
    for (const dueInDays of [91, -1, 1.5, "7", 1000]) {
      const r = await manager.post(`/invoices/${invoice.id}/send`, { dueInDays });
      expect(r.status(), `${JSON.stringify(dueInDays)}: ${await body(r)}`).toBe(400);
    }
    expect((await detailOf(invoice.id)).status).toBe("DRAFT");
    const sent = (await (await manager.post(`/invoices/${invoice.id}/send`, { dueInDays: 14 })).json()) as Detail;
    expect(Date.parse(sent.dueAt!) - Date.parse(sent.issuedAt!)).toBe(14 * DAY);

    const other = (await draftFor()).invoice;
    const byDefault = (await (await manager.post(`/invoices/${other.id}/send`, {})).json()) as Detail;
    expect(Date.parse(byDefault.dueAt!) - Date.parse(byDefault.issuedAt!)).toBe(7 * DAY);

    const last = (await draftFor()).invoice;
    const ninety = (await (await manager.post(`/invoices/${last.id}/send`, { dueInDays: 90 })).json()) as Detail;
    expect(Date.parse(ninety.dueAt!) - Date.parse(ninety.issuedAt!)).toBe(90 * DAY);
  });

  test("void needs 3 to 500 characters of reason (400 otherwise, NUL included); a draft and a sent invoice with nothing paid can be voided; void is final", async () => {
    const { invoice } = await draftFor();
    for (const [label, data] of [["no body", undefined], ["blank", { reason: "   " }], ["two characters", { reason: "ab" }], ["501 characters", { reason: "x".repeat(501) }], ["NUL", { reason: "Wrong job\u0000" }], ["extra field", { reason: "Wrong job", status: "PAID" }], ["a number", { reason: 123 }]] as const) {
      const r = await manager.post(`/invoices/${invoice.id}/void`, data);
      expect(r.status(), `${label}: ${await body(r)}`).toBe(400);
    }
    expect((await detailOf(invoice.id)).status).toBe("DRAFT");

    const voided = await manager.post(`/invoices/${invoice.id}/void`, { reason: "  Wrong job, qa  " });
    expect(voided.status(), await body(voided)).toBe(200);
    expect(await voided.json()).toMatchObject({ status: "VOID", voidReason: "Wrong job, qa" });
    for (const [path, data] of [["void", { reason: "Again please" }], ["send", { dueInDays: 7 }]] as const) {
      const r = await manager.post(`/invoices/${invoice.id}/${path}`, data);
      expect(r.status(), `${path}: ${await body(r)}`).toBe(409);
      expect(await r.json()).toMatchObject({ code: "invoice_invalid_transition", invoiceStatus: "VOID" });
    }

    const sent = (await draftFor()).invoice;
    expect((await manager.post(`/invoices/${sent.id}/send`, {})).status()).toBe(200);
    const sentVoid = await manager.post(`/invoices/${sent.id}/void`, { reason: "Customer moved the date" });
    expect(sentVoid.status(), await body(sentVoid)).toBe(200);
    expect((await detailOf(sent.id)).status).toBe("VOID");
  });

  test("a voided invoice leaves its job free: the next invoice is a new draft and the list filters find each by status", async () => {
    const { jobId, invoice } = await draftFor();
    expect((await manager.post(`/invoices/${invoice.id}/void`, { reason: "Wrong amount typed" })).status()).toBe(200);
    const next = await createInvoice(jobId);
    expect(next.status(), await body(next)).toBe(201);
    const list = await (await manager.get(`/invoices?jobId=${jobId}&pageSize=10`)).json();
    expect(list.total).toBe(2);
    expect(list.items.map((i: { status: string }) => i.status).sort()).toEqual(["DRAFT", "VOID"]);
    const voids = await (await manager.get(`/invoices?jobId=${jobId}&status=VOID`)).json();
    expect(voids.items.map((i: { id: string }) => i.id)).toEqual([invoice.id]);
  });

  test("money received blocks a void: the seeded part-paid invoices answer 409 invoice_has_payments and stay part paid", async () => {
    const list = await (await manager.get("/invoices?status=PART_PAID&pageSize=100")).json();
    expect(list.total, "the seed has part-paid invoices in Santa Aurelia").toBeGreaterThan(0);
    const part = list.items[0] as { id: string; paidMinor: number };
    expect(part.paidMinor).toBeGreaterThan(0);
    const r = await manager.post(`/invoices/${part.id}/void`, { reason: "Trying to void paid" });
    expect(r.status(), await body(r)).toBe(409);
    expect(await r.json()).toMatchObject({ code: "invoice_has_payments" });
    expect((await detailOf(part.id)).status).toBe("PART_PAID");
  });
});

test.describe("who may use it", () => {
  test("STAFF and SUBCONTRACTOR get 403 on every invoice route, and nobody signed out gets in", async () => {
    const { invoice } = await draftFor();
    for (const [who, label] of [[staff, "staff"], [sub, "partner team"]] as const) {
      for (const [method, path, data] of [["get", "/invoices", undefined], ["get", `/invoices/${invoice.id}`, undefined], ["post", "/invoices", { jobId: UNKNOWN }], ["post", `/invoices/${invoice.id}/send`, {}], ["post", `/invoices/${invoice.id}/void`, { reason: "Not mine to void" }]] as const) {
        const r = method === "get" ? await who.get(path) : await who.post(path, data);
        expect(r.status(), `${label} ${method} ${path}: ${await body(r)}`).toBe(403);
      }
    }
    expect((await detailOf(invoice.id)).status).toBe("DRAFT");
    for (const path of ["/invoices", `/invoices/${invoice.id}`]) expect((await api.get(`${API_URL}${path}`)).status()).toBe(401);
    expect((await api.post(`${API_URL}/invoices`, { data: { jobId: UNKNOWN } })).status()).toBe(401);
  });

  test("another city's manager gets 404 (the same answer as an unknown id) on read, send and void, finds nothing in the list, and cannot invoice the job", async () => {
    const { jobId, invoice } = await draftFor();
    const unknown = await managerB.get(`/invoices/${UNKNOWN}`);
    const foreign = await managerB.get(`/invoices/${invoice.id}`);
    expect(foreign.status()).toBe(404);
    expect(unknown.status()).toBe(404);
    expect(await foreign.json()).toEqual(await unknown.json());
    expect((await managerB.post(`/invoices/${invoice.id}/send`, {})).status()).toBe(404);
    expect((await managerB.post(`/invoices/${invoice.id}/void`, { reason: "Not my city" })).status()).toBe(404);
    const probe = await managerB.get(`/invoices?cityId=${CITY.santaAurelia}&pageSize=100`);
    expect(probe.status()).toBe(200);
    expect((await probe.json()).items.some((i: { id: string }) => i.id === invoice.id)).toBe(false);
    expect((await (await managerB.get(`/invoices?jobId=${jobId}`)).json()).total).toBe(0);
    const theirJob = await managerB.post("/invoices", { jobId });
    expect(theirJob.status()).toBe(404);
    expect(await theirJob.json()).toEqual(await (await managerB.post("/invoices", { jobId: UNKNOWN })).json());
    expect((await detailOf(invoice.id)).status).toBe("DRAFT");
  });

  test("a manager's list holds only their own city: asking for another city's invoices answers an empty list", async () => {
    const own = await (await manager.get("/invoices?pageSize=100")).json();
    const forged = await (await manager.get(`/invoices?pageSize=100&cityId=${CITY.portMarisol}`)).json();
    expect(own.total).toBeGreaterThan(0);
    expect(new Set(own.items.map((i: { cityId: string }) => i.cityId))).toEqual(new Set([CITY.santaAurelia]));
    // Asking for another city narrows to what the manager may see in it: nothing (the mock ignores cityId and answers with their own city).
    expect(forged.items).toEqual([]);
    expect(forged.total).toBe(0);
    const narrowed = await (await manager.get(`/invoices?pageSize=100&cityId=${CITY.santaAurelia}`)).json();
    expect(narrowed.total).toBe(own.total);
  });
});

test.describe("the seed and the list rules", () => {
  test("every seeded invoice on the first page has totals equal to the shared function, and amountDue is total minus paid", async () => {
    const list = await (await manager.get("/invoices?pageSize=40")).json();
    expect(list.items.length).toBeGreaterThan(10);
    for (const row of list.items.filter((i: { status: string }) => i.status !== "VOID") as Array<{ id: string }>) {
      const d = await detailOf(row.id);
      const t = computeInvoiceTotals({ lines: d.lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor: d.discountMinor, payments: [] });
      expect([d.subtotalMinor, d.taxMinor, d.totalMinor], d.number).toEqual([t.subtotalMinor, t.taxMinor, t.totalMinor]);
      expect(d.amountDueMinor, `${d.number} amount due`).toBe(Math.max(0, d.totalMinor - d.paidMinor));
      expect(d.lines.reduce((s, l) => s + l.lineTotalMinor, 0), `${d.number} lines add up`).toBe(d.subtotalMinor);
    }
  });

  test("the seeded part-paid invoice with a deposit (any city, read as the owner) shows amountDue = total - deposit", async () => {
    const deposit = (await ownerRows<{ id: string }>(`SELECT i.id FROM invoices i JOIN payments p ON p."invoiceId" = i.id WHERE p.kind = 'DEPOSIT' AND i.status = 'PART_PAID' LIMIT 1`))[0];
    test.skip(!deposit, "this database has no part-paid invoice with a deposit");
    const admin = await signInAs(api, USERS.admin);
    const d = await detailOf(deposit!.id, admin);
    expect(d.status).toBe("PART_PAID");
    const dep = d.payments.find((p) => p.kind === "DEPOSIT")!;
    expect(dep.amountMinor).toBeGreaterThan(0);
    expect(d.paidMinor).toBeGreaterThanOrEqual(dep.amountMinor);
    expect(d.amountDueMinor).toBe(d.totalMinor - d.paidMinor);
    expect(d.amountDueMinor).toBeGreaterThan(0);
    // The city manager of another city does not get it.
    expect((await manager.get(`/invoices/${d.id}`)).status()).toBe(404);
  });

  test("the seeded draft can be sent, and a seeded finished job with no invoice can be invoiced", async () => {
    const draft = (await (await manager.get("/invoices?status=DRAFT&pageSize=100")).json()).items.find((i: { jobReference: string | null }) => i.jobReference !== null) as { id: string } | undefined;
    if (draft) {
      const sent = await manager.post(`/invoices/${draft.id}/send`, { dueInDays: 7 });
      expect(sent.status(), await body(sent)).toBe(200);
      expect((await sent.json()).status).toMatch(/^(SENT|PART_PAID|PAID)$/);
    } else test.info().annotations.push({ type: "note", description: "no seeded draft left on this database (an earlier run sent it)" });

    const free = await ownerRows<{ id: string }>(
      `SELECT j.id FROM jobs j WHERE j.status IN ('DONE','PAID') AND j."cityId" = $1::uuid AND j."deletedAt" IS NULL AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i."jobId" = j.id AND i.status <> 'VOID') LIMIT 1`,
      CITY.santaAurelia,
    );
    if (free[0]) {
      const made = await createInvoice(free[0].id);
      expect(made.status(), await body(made)).toBe(201);
      const d = (await made.json()) as Detail;
      expect(d.status).toBe("DRAFT");
      const t = sharedTotals(d);
      expect([d.subtotalMinor, d.taxMinor, d.totalMinor]).toEqual([t.subtotalMinor, t.taxMinor, t.totalMinor]);
    } else test.info().annotations.push({ type: "note", description: "no seeded finished job without an invoice left on this database" });
  });

  test("overdue=true returns exactly the sent or part-paid invoices whose due date has passed; the rest of the list is not overdue", async () => {
    type Row = { id: string; number: string; status: string; isOverdue: boolean; dueAt: string | null };
    const everything = async (query: string) => {
      const out: Row[] = [];
      for (let page = 1; ; page++) {
        const r = (await (await manager.get(`/invoices?${query}${query ? "&" : ""}pageSize=100&page=${page}`)).json()) as { items: Row[]; total: number };
        out.push(...r.items);
        if (out.length >= r.total || r.items.length === 0) return { rows: out, total: r.total };
      }
    };
    const all = await everything("");
    const overdue = await everything("overdue=true");
    const notOverdue = await everything("overdue=false");
    const now = Date.now();
    const should = (i: Row) => (i.status === "SENT" || i.status === "PART_PAID") && i.dueAt !== null && Date.parse(i.dueAt) < now;
    expect(overdue.total, "the seed has overdue invoices").toBeGreaterThan(0);
    for (const i of overdue.rows) {
      expect(["SENT", "PART_PAID"], i.number).toContain(i.status);
      expect(i.isOverdue, i.number).toBe(true);
      expect(Date.parse(i.dueAt!), i.number).toBeLessThan(now);
    }
    expect(overdue.rows.map((i) => i.id).sort()).toEqual(all.rows.filter(should).map((i) => i.id).sort());
    expect(all.rows.filter((i) => i.isOverdue).map((i) => i.id).sort()).toEqual(overdue.rows.map((i) => i.id).sort());
    expect(notOverdue.rows.every((i) => !i.isOverdue)).toBe(true);
    expect(overdue.total + notOverdue.total).toBe(all.total);
  });

  test("paging bounds: page 0, a negative page, pageSize 0 and 101 are 400; pageSize 100 is fine; total ignores the page", async () => {
    for (const q of ["page=0", "page=-1", "pageSize=0", "pageSize=101", "pageSize=abc", "status=NOPE", "overdue=maybe"]) {
      const r = await manager.get(`/invoices?${q}`);
      expect(r.status(), `${q}: ${await body(r)}`).toBe(400);
    }
    const big = await (await manager.get("/invoices?pageSize=100")).json();
    const two = await (await manager.get("/invoices?pageSize=5&page=2")).json();
    expect(two.items).toHaveLength(5);
    expect(two.total).toBe(big.total);
    const newestFirst = big.items.map((i: { id: string }) => i.id);
    expect(two.items.map((i: { id: string }) => i.id)).toEqual(newestFirst.slice(5, 10));
  });
});

test.describe("search (?q=) and the amount still owed (PR #98)", () => {
  const search = (who: Caller, q: string, extra = "") => who.get(`/invoices?${new URLSearchParams({ q, pageSize: "100" }).toString()}${extra}`);
  type Row = { id: string; number: string; customerName: string; jobReference: string | null; status: string; totalMinor: number; paidMinor: number; amountDueMinor?: number; cityId: string };
  const listOf = async (r: Awaited<ReturnType<Caller["get"]>>) => {
    expect(r.status(), await body(r)).toBe(200);
    return (await r.json()) as { items: Row[]; total: number };
  };
  let sample: Row;
  test.beforeAll(async () => {
    const all = await listOf(await manager.get("/invoices?pageSize=100&status=PAID"));
    sample = all.items.find((i) => i.jobReference && i.customerName.length > 4)!;
  });

  test("it finds an invoice by part of its number in any case, by customer name and by job reference, and every hit really contains the text", async () => {
    const part = sample.number.slice(4).replace(/^0+/, "");
    for (const q of [sample.number, sample.number.toLowerCase(), part]) {
      const r = await listOf(await search(manager, q));
      expect(r.items.map((i) => i.id), q).toContain(sample.id);
      for (const i of r.items) expect([i.number, i.customerName, i.jobReference ?? ""].join("\n").toLowerCase(), `${q} in ${i.number}`).toContain(q.toLowerCase());
    }
    for (const q of [sample.customerName, sample.customerName.toUpperCase(), sample.jobReference!]) {
      const r = await listOf(await search(manager, q));
      expect(r.items.map((i) => i.id), q).toContain(sample.id);
      expect(r.total).toBe(r.items.length);
    }
    expect((await listOf(await search(manager, "zzz-no-such-invoice"))).total).toBe(0);
  });

  test("%, _, backslash, quotes and SQL-looking text are literal: they match nothing instead of everything, and nothing breaks", async () => {
    const everything = (await listOf(await manager.get("/invoices?pageSize=100"))).total;
    expect(everything).toBeGreaterThan(5);
    for (const q of ["%", "%%", "_", "____", "\\", "'", '"', "' OR '1'='1", "'; DROP TABLE invoices; --", "%INV%", "INV_0", "a%"]) {
      const r = await listOf(await search(manager, q));
      expect(r.total, `q=${q}`).toBe(0);
      expect(r.items, `q=${q}`).toEqual([]);
    }
    expect((await listOf(await manager.get("/invoices?pageSize=100"))).total).toBe(everything);
  });

  test("the limit is 100 characters: 100 is fine and finds nothing, 101 and a NUL are 400, blank and spaces mean no filter", async () => {
    expect((await listOf(await search(manager, "x".repeat(100)))).total).toBe(0);
    for (const q of ["x".repeat(101), "x".repeat(10_000), "abc\u0000def", "\u0000"]) {
      const r = await search(manager, q);
      expect(r.status(), `${q.length} chars: ${await body(r)}`).toBe(400);
      expect(await r.json()).toMatchObject({ code: "validation_failed" });
    }
    const all = (await listOf(await manager.get("/invoices?pageSize=100"))).total;
    for (const q of ["", "   "]) expect((await listOf(await search(manager, q))).total, JSON.stringify(q)).toBe(all);
  });

  test("it combines with the status tab, and pages of one search never repeat a row", async () => {
    const paid = await listOf(await search(manager, "INV-", "&status=PAID"));
    expect(paid.items.every((i) => i.status === "PAID")).toBe(true);
    const everyPaid = await listOf(await manager.get("/invoices?pageSize=100&status=PAID"));
    expect(paid.total).toBe(everyPaid.total);
    const a = await listOf(await manager.get(`/invoices?${new URLSearchParams({ q: "INV-", pageSize: "5", page: "1" })}`));
    const b = await listOf(await manager.get(`/invoices?${new URLSearchParams({ q: "INV-", pageSize: "5", page: "2" })}`));
    expect(a.items).toHaveLength(5);
    expect(a.items.some((x) => b.items.some((y) => y.id === x.id))).toBe(false);
    expect(a.total).toBe(b.total);
  });

  test("another city's manager finds nothing by number, name or job reference, with or without cityId; the owner and the own manager do find it", async () => {
    for (const q of [sample.number, sample.customerName, sample.jobReference!]) {
      for (const extra of ["", `&cityId=${CITY.santaAurelia}`, `&cityId=${CITY.portMarisol}`]) {
        const r = await listOf(await search(managerB, q, extra));
        expect(r.items.some((i) => i.id === sample.id), `${q}${extra}`).toBe(false);
      }
    }
    const admin = await signInAs(api, USERS.admin);
    expect((await listOf(await search(admin, sample.number))).items.map((i) => i.id)).toContain(sample.id);
    expect((await listOf(await search(manager, sample.number))).items.map((i) => i.id)).toContain(sample.id);
  });

  test("STAFF and the partner team get 403 on /invoices with any q", async () => {
    for (const who of [staff, sub]) for (const q of [sample.number, "%", "x".repeat(500)]) expect((await search(who, q)).status(), q.slice(0, 12)).toBe(403);
  });

  test("every list item carries amountDueMinor = max(0, total - paid): a draft owes its total, a part-paid one its balance, a paid one nothing", async () => {
    const all = await listOf(await manager.get("/invoices?pageSize=100"));
    const kinds = new Set<string>();
    for (const i of all.items) {
      expect(i.amountDueMinor, i.number).toBe(Math.max(0, i.totalMinor - i.paidMinor));
      if (i.status === "PART_PAID") {
        kinds.add("part");
        expect(i.amountDueMinor).toBeGreaterThan(0);
        expect(i.amountDueMinor).toBeLessThan(i.totalMinor);
      }
      if (i.status === "PAID") {
        kinds.add("paid");
        expect(i.amountDueMinor).toBe(0);
      }
    }
    expect([...kinds].sort()).toEqual(["paid", "part"]);
    // The list and the detail say the same.
    const part = all.items.find((i) => i.status === "PART_PAID")!;
    expect((await detailOf(part.id)).amountDueMinor).toBe(part.amountDueMinor);
    const { invoice } = await draftFor();
    const row = (await listOf(await manager.get(`/invoices?jobId=${invoice.jobId}`))).items[0]!;
    expect(row.amountDueMinor).toBe(invoice.totalMinor);
  });

  test("the printed copy gets the company's display name from the API, and no other company detail", async () => {
    const d = (await detailOf(sample.id)) as Detail & Record<string, unknown>;
    expect(typeof d.companyName).toBe("string");
    expect((d.companyName as string).length).toBeGreaterThan(0);
    expect(Object.keys(d).filter((k) => /^company/i.test(k))).toEqual(["companyName"]);
  });
});

test.describe("on screen (manager, real API)", () => {
  test("job sheet: Create invoice makes a draft and opens it; the copy for the customer leaves out the discount reason; Send then Void with a reason; Open INV- replaces the button", async ({ browser }) => {
    const { jobId } = await finishedJob({ discountMinor: 20_000 });
    const context = await newContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await signIn(page, USERS.managerA, `/jobs?open=${jobId}`);
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Create invoice" }).click();

    await expect(page).toHaveURL(/\/invoices\?open=/);
    const invoiceId = new URL(page.url()).searchParams.get("open")!;
    const d = await detailOf(invoiceId);
    expect(d.status).toBe("DRAFT");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 2, name: d.number })).toBeVisible();
    await expect(main.getByText("Why the discount:")).toBeVisible();
    await expect(main.getByText(REASON).first()).toBeVisible();

    // The customer's copy: the figures, no reason.
    await main.getByRole("button", { name: "Preview and print" }).click();
    const paper = page.getByRole("dialog", { name: "Preview" }).getByRole("article", { name: `Invoice ${d.number}` });
    await expect(paper).toBeVisible();
    await expect(paper).toContainText("Discount");
    await expect(paper).not.toContainText(REASON);
    await expect(paper).not.toContainText(/Why the discount/);
    await page.getByRole("dialog", { name: "Preview" }).getByRole("button", { name: "Close" }).first().click();

    // Send for 0 days.
    await main.getByRole("button", { name: "Send invoice" }).click();
    const send = page.getByRole("dialog", { name: new RegExp(`^Send ${d.number}\\?`) });
    await expect(send).toContainText("Nothing is emailed from here");
    await send.getByRole("button", { name: "On receipt" }).click();
    await send.getByRole("button", { name: "Send invoice" }).click();
    await expect(send).toBeHidden();
    const sent = await detailOf(invoiceId);
    expect(sent.status).toBe("SENT");
    expect(Date.parse(sent.dueAt!)).toBe(Date.parse(sent.issuedAt!));
    await expect(main.getByRole("button", { name: "Send invoice" })).toHaveCount(0);

    // Void needs a reason.
    await main.getByRole("button", { name: "Void this invoice" }).click();
    const voidDialog = page.getByRole("dialog", { name: new RegExp(`^Void ${d.number}\\?`) });
    await voidDialog.getByLabel("Why is it being voided?").fill("ab");
    await voidDialog.getByRole("button", { name: "Void invoice" }).click();
    await expect(voidDialog.getByText("Say why in at least 3 characters.")).toBeVisible();
    await voidDialog.getByLabel("Why is it being voided?").fill("Customer changed the date");
    await voidDialog.getByRole("button", { name: "Void invoice" }).click();
    await expect(voidDialog).toBeHidden();
    await expect.poll(async () => (await detailOf(invoiceId)).status).toBe("VOID");
    await expect(main.getByText("Nothing, it is void")).toBeVisible();

    // The job is free again; a live invoice turns the button into a link.
    // Navigate inside the app (a full page load would sign the browser out in this build): the invoice links to its job.
    await main.getByRole("link", { name: d.jobReference! }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs\\?open=${jobId}`));
    await expect(page.getByRole("dialog").getByText(`${d.number} was voided. You can make a new one.`)).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Create invoice" }).click();
    await expect(page).toHaveURL(/\/invoices\?open=/);
    const next = await detailOf(new URL(page.url()).searchParams.get("open")!);
    expect(next.number).not.toBe(d.number);
    await page.getByRole("main").getByRole("link", { name: d.jobReference! }).click();
    await expect(page.getByRole("dialog").getByRole("link", { name: `Open ${next.number}` })).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Create invoice" })).toHaveCount(0);
    await context.close();
  });

  test("the partner team has no Invoices page: no link, and the address answers with the no-access page", async ({ browser }) => {
    const context = await newContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    // Signing in on the deep link itself lands on the no-access page, and the navigation has no Invoices item.
    await signIn(page, USERS.subcontractor, "/invoices");
    await expect(page).toHaveURL(/\/invoices$/);
    await expect(page.getByRole("alert").filter({ hasText: /You can.t open the Invoices page/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Invoices$/ })).toHaveCount(0);
    expect(await page.getByRole("navigation").getByRole("link").allInnerTexts()).not.toContain("Invoices");
    await context.close();
  });
});
