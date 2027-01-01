/**
 * Phase 4c, the money cases of docs/PAYROLL.md §9 end to end through the HTTP app, migrations and RLS: a lost card dispute (fake Stripe,
 * signed webhooks), a repayment after a refund, and a job finished before a rule change but paid after it.
 *
 * Every amount is written out by hand (half up, to the centavo) from: price 333,335 + 12% VAT = total 373,335; commission 10% of 333,335 =
 * 33,334, split as 16,667 + 16,667; the city manager's flat 5,001. After 100,001 goes back, 273,334 of 373,335 is left:
 *   16,667 * 273,334 / 373,335 = 12,202.6 -> 12,203, so 4,464 comes back from each cleaner;
 *    5,001 * 273,334 / 373,335 =  3,661.4 ->  3,661, so 1,340 comes back from the manager.
 */
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { PayRunDetail, PayStatementDetail, payPeriodFor } from "@dispatchly/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PAYMENT_MESSAGE_PORT } from "../../src/payments/payment-message.js";
import { PAYMENT_PROVIDER } from "../../src/payments/payment-provider.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { checkoutSession, FakePaymentProvider, fakeStripeKey, fakeWebhookSecret, signHeader, stripeEvent, stripeId } from "../support/fake-stripe.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const PRICE = 333_335, TOTAL = 373_335, BACK = 100_001;
const SHARE = 16_667, MANAGER = 5_001;
const SHARE_BACK = 4_464, MANAGER_BACK = 1_340;

const owner = ownerClient();
const secret = fakeWebhookSecret();
let app: INestApplication;
let close: () => Promise<void>;
const tokens: Record<string, string> = {};
const http = () => request(app.getHttpServer());
/** Each call from its own address (TRUST_PROXY=1), so the per-address limit is not part of the test. */
let caller = 0;
const from = () => `198.51.${100 + Math.floor(caller / 250)}.${(caller++ % 250) + 1}`;
const get = (url: string) => http().get(url).set("X-Forwarded-For", from()).set("Authorization", `Bearer ${tokens.admin}`);
const post = (url: string, body: object = {}, key?: string) =>
  http().post(url).set({ "X-Forwarded-For": from(), Authorization: `Bearer ${tokens.admin}`, ...(key ? { "Idempotency-Key": key } : {}) }).send(body);

const DAY = 86_400_000;
const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10); // Asia/Manila
const current = payPeriodFor(today);
const back = (start: string) => payPeriodFor(new Date(Date.parse(start) - DAY).toISOString().slice(0, 10));
const last = back(current.periodStart);
const older = back(last.periodStart);

const customerA = id("ca", 61), addressA = id("aa", 61), customerB = id("ca", 62), addressB = id("aa", 62);
const at = (city: string) => (city === F.cityA ? { customerId: customerA, addressId: addressA } : { customerId: customerB, addressId: addressB });
const managerOf = (city: string) => (city === F.cityA ? F.mgrA : F.mgrB);

/** The database clock, which is what "first done" and a rule's dates are compared by. */
const dbNow = async () => (await owner.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp()::timestamptz(3) AS now`)[0]!.now;

let n = 0;
/** A job by both cleaners (staffA1 leads), finished at `doneAt`. Each on its own day, so nobody clashes. */
async function finished(city: string, doneAt: Date): Promise<string> {
  const start = new Date(Date.UTC(2025, 0, 6, 1) + n++ * DAY);
  const slot = { slotStart: start, slotEnd: new Date(start.getTime() + 3_000_000) };
  const job = await owner.job.create({ data: { companyId: F.company, cityId: city, serviceId: F.svcRegular, ...at(city), scheduledStart: slot.slotStart, scheduledEnd: slot.slotEnd } });
  for (const [i, userId] of [F.staffA1, F.staffA2].entries()) await owner.jobAssignment.create({ data: { companyId: F.company, cityId: city, jobId: job.id, userId, isLead: i === 0, ...slot } });
  await owner.job.update({ where: { id: job.id }, data: { status: "IN_PROGRESS", startedAt: new Date(doneAt.getTime() - 3_000_000) } });
  await owner.job.update({ where: { id: job.id }, data: { status: "DONE", completedAt: doneAt } });
  return job.id;
}
const inPeriod = (p: { periodStart: string }) => new Date(Date.parse(p.periodStart) + 2 * DAY);

async function invoice(jobId: string): Promise<string> {
  const made = await post("/invoices", { jobId, lines: [{ description: "Regular clean", unitPriceMinor: PRICE, qty: 1 }] }).expect(201);
  const sent = await post(`/invoices/${made.body.id}/send`).expect(200);
  expect(sent.body.totalMinor).toBe(TOTAL);
  return made.body.id as string;
}
/** The history row of PAID is moved into `period` by the owner (triggers off: it is append-only), so the period can be over. */
async function paidIn(jobId: string, period: { periodStart: string }) {
  await owner.$transaction([
    owner.$executeRaw`SET LOCAL session_replication_role = replica`,
    owner.$executeRaw`UPDATE "job_status_events" SET "at" = ${new Date(Date.parse(period.periodStart) + 3 * DAY)} WHERE "jobId" = ${jobId}::uuid AND "toStatus" = 'PAID'`,
  ]);
}
const cash = (invoiceId: string, amountMinor: number) => post(`/invoices/${invoiceId}/payments`, { method: "CASH", amountMinor, receivedAt: new Date(Date.now() - 1000).toISOString() }, randomUUID()).expect(201);

function webhook(event: object) {
  const body = JSON.stringify(event);
  return http().post("/webhooks/stripe").set({ "Content-Type": "application/json; charset=utf-8", "Stripe-Signature": signHeader(body, secret) }).send(body).expect(200);
}
/** Paid by card: a pay link, then Stripe's signed "session completed". */
async function card(invoiceId: string): Promise<{ intent: string }> {
  const link = await post(`/invoices/${invoiceId}/payment-link`, {}, randomUUID()).expect(201);
  const session = (await owner.payment.findUniqueOrThrow({ where: { id: link.body.paymentId } })).providerRef!;
  const intent = stripeId("pi");
  await webhook(stripeEvent("checkout.session.completed", checkoutSession(session, TOTAL, intent)));
  return { intent };
}
const dispute = (dp: string, intent: string, amount: number, status: string) => ({ id: dp, object: "dispute", amount, currency: "php", status, payment_intent: intent });
async function lose(intent: string, amount: number) {
  const dp = stripeId("dp");
  await webhook(stripeEvent("charge.dispute.created", dispute(dp, intent, amount, "needs_response")));
  await webhook(stripeEvent("charge.dispute.closed", dispute(dp, intent, amount, "lost")));
}

const build = async (city: string, period: { periodStart: string }) => {
  const r = await post("/pay-runs", { cityId: city, periodStart: period.periodStart });
  expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
  return PayRunDetail.parse(r.body);
};
const statement = async (run: PayRunDetail, userId: string) => {
  const s = run.statements.find((x) => x.userId === userId);
  expect(s, `a statement for ${userId}`).toBeTruthy();
  return PayStatementDetail.parse((await get(`/pay-statements/${s!.id}`).expect(200)).body);
};
/** [kind, amount] of one job's lines on a statement. */
const linesFor = async (run: PayRunDetail, userId: string, jobId: string) => (await statement(run, userId)).lines.filter((l) => l.jobId === jobId).map((l) => [l.kind, l.amountMinor]);
const approveAll = async (run: PayRunDetail) => {
  for (const s of run.statements.filter((x) => x.status === "DRAFT")) await post(`/pay-statements/${s.id}/approve`, { expectedNetMinor: s.netMinor }).expect(200);
};
const payAll = async (run: PayRunDetail) => {
  for (const s of run.statements) await post(`/pay-statements/${s.id}/mark-paid`).expect(200);
};
/** Everything a person has been given for a job on statements that can no longer change. */
const settled = async (userId: string, jobId: string) =>
  (await owner.payLine.aggregate({ where: { userId, jobId, statement: { status: { not: "DRAFT" } } }, _sum: { amountMinor: true } }))._sum.amountMinor ?? 0;

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp(
    (b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()).overrideProvider(PAYMENT_PROVIDER).useValue(new FakePaymentProvider()).overrideProvider(PAYMENT_MESSAGE_PORT).useValue({ enqueue: async () => {} }),
    { TRUST_PROXY: "1", CORS_ORIGINS: "https://app.example.test", STRIPE_SECRET_KEY: fakeStripeKey(), STRIPE_WEBHOOK_SECRET: secret, PAYMENT_RETURN_URL: "https://app.example.test/pay" },
  ));
  tokens.admin = (await http().post("/auth/login").send({ email: emailOf("Ana Admin"), password: PASSWORD, companySlug: F.slug }).expect(200)).body.accessToken;
  await owner.customer.createMany({
    data: [
      { id: customerA, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 333 0061" },
      { id: customerB, companyId: F.company, cityId: F.cityB, name: "Bea Bautista", phone: "0917 333 0062" },
    ],
  });
  await owner.address.createMany({
    data: [
      { id: addressA, companyId: F.company, cityId: F.cityA, customerId: customerA, line1: "12 Mabini St", postcode: "6000" },
      { id: addressB, companyId: F.company, cityId: F.cityB, customerId: customerB, line1: "1 Bonifacio St", postcode: "7000" },
    ],
  });
  const effectiveFrom = new Date(Date.parse(older.periodStart) - 60 * DAY);
  await owner.commissionRule.createMany({
    data: [
      { companyId: F.company, role: "STAFF", kind: "PERCENT", rateBps: 1_000, effectiveFrom },
      { companyId: F.company, role: "CITY_MANAGER", kind: "FLAT", flatMinor: MANAGER, effectiveFrom },
    ],
  });
});
afterAll(async () => {
  await close?.();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("a card dispute that is lost", () => {
  const city = F.cityB;
  const manager = managerOf(city);
  let paidOut: string, unpaid: string, next: string;
  let intent: string;

  it("after the commission was paid: nothing moves while it is open or when it is won, then exactly the share goes back once it is lost", async () => {
    paidOut = await finished(city, inPeriod(older));
    ({ intent } = await card(await invoice(paidOut)));
    await paidIn(paidOut, older);
    const first = await build(city, older);
    expect(await linesFor(first, F.staffA1, paidOut)).toEqual([["COMMISSION", SHARE]]);
    expect(await linesFor(first, F.staffA2, paidOut)).toEqual([["COMMISSION", SHARE]]);
    expect(await linesFor(first, manager, paidOut)).toEqual([["COMMISSION", MANAGER]]);
    await approveAll(first);
    await payAll(first);

    const won = stripeId("dp");
    await webhook(stripeEvent("charge.dispute.created", dispute(won, intent, BACK, "needs_response")));
    expect((await build(city, last)).statements, "an open dispute takes nothing").toEqual([]);
    await webhook(stripeEvent("charge.dispute.closed", dispute(won, intent, BACK, "won")));
    expect((await build(city, last)).statements, "a won dispute takes nothing").toEqual([]);

    await lose(intent, BACK);
    const run = await build(city, last);
    for (const [userId, amount] of [[F.staffA1, SHARE_BACK], [F.staffA2, SHARE_BACK], [manager, MANAGER_BACK]] as const) {
      expect(await linesFor(run, userId, paidOut)).toEqual([["REFUND_DEDUCTION", -amount]]);
      expect(run.statements.find((s) => s.userId === userId)).toMatchObject({ netMinor: -amount, payoutMinor: 0 });
    }
    const again = await build(city, last);
    expect(again.statements.map((s) => [s.userId, s.netMinor])).toEqual(run.statements.map((s) => [s.userId, s.netMinor]));
  });

  it("before approval: the draft shows only what is still earned, to the centavo", async () => {
    unpaid = await finished(city, inPeriod(last));
    const second = await card(await invoice(unpaid));
    await paidIn(unpaid, last);
    expect(await linesFor(await build(city, last), F.staffA1, unpaid)).toEqual([["COMMISSION", SHARE]]);
    await lose(second.intent, BACK);
    const run = await build(city, last);
    expect(await linesFor(run, F.staffA1, unpaid)).toEqual([["COMMISSION", SHARE - SHARE_BACK]]);
    expect(await linesFor(run, manager, unpaid)).toEqual([["COMMISSION", MANAGER - MANAGER_BACK]]);
    expect(run.statements.find((s) => s.userId === F.staffA1)!.netMinor).toBe(SHARE - 2 * SHARE_BACK);
    await approveAll(run);
  });

  it("the rest of the first charge is lost too: the whole share has then come back, and no more", async () => {
    await lose(intent, TOTAL - BACK);
    next = await finished(city, await dbNow());
    const id = await invoice(next);
    await cash(id, TOTAL);
    const run = await build(city, current);
    expect(await linesFor(run, F.staffA1, paidOut)).toEqual([["REFUND_DEDUCTION", -(SHARE - SHARE_BACK)]]);
    expect(await linesFor(run, manager, paidOut)).toEqual([["REFUND_DEDUCTION", -(MANAGER - MANAGER_BACK)]]);
    expect(await linesFor(run, F.staffA1, next)).toEqual([["COMMISSION", SHARE]]);
    expect(await settled(F.staffA1, paidOut)).toBe(SHARE - SHARE_BACK);
    expect(await linesFor(run, F.staffA1, unpaid), "the already approved job adds nothing").toEqual([]);
  });
});

describe("a repayment after a refund", () => {
  const city = F.cityA;
  let job: string, other: string, invoiceId: string;

  it("is deducted on one approved run and paid back on the next, leaving exactly one share", async () => {
    job = await finished(city, inPeriod(older));
    invoiceId = await invoice(job);
    await cash(invoiceId, TOTAL);
    await paidIn(job, older);
    const first = await build(city, older);
    await approveAll(first);
    await payAll(first);
    expect(await settled(F.staffA1, job)).toBe(SHARE);

    const payment = await owner.payment.findFirstOrThrow({ where: { invoiceId } });
    await post(`/payments/${payment.id}/refunds`, { amountMinor: BACK, reason: "One room was missed" }, randomUUID()).expect(201);
    // A second job in the same run, so the deduction is really withheld from money and not merely carried.
    other = await finished(city, inPeriod(last));
    await cash(await invoice(other), TOTAL);
    await paidIn(other, last);
    const second = await build(city, last);
    expect(await linesFor(second, F.staffA1, job)).toEqual([["REFUND_DEDUCTION", -SHARE_BACK]]);
    expect(await linesFor(second, F.mgrA, job)).toEqual([["REFUND_DEDUCTION", -MANAGER_BACK]]);
    expect(second.statements.find((s) => s.userId === F.staffA1)).toMatchObject({ netMinor: SHARE - SHARE_BACK, payoutMinor: SHARE - SHARE_BACK });
    await approveAll(second);
    expect(await settled(F.staffA1, job)).toBe(SHARE - SHARE_BACK);

    await cash(invoiceId, BACK);
    const third = await build(city, current);
    expect(await linesFor(third, F.staffA1, job)).toEqual([["COMMISSION", SHARE_BACK]]);
    expect(await linesFor(third, F.staffA2, job)).toEqual([["COMMISSION", SHARE_BACK]]);
    expect(await linesFor(third, F.mgrA, job)).toEqual([["COMMISSION", MANAGER_BACK]]);
    expect(third.statements.find((s) => s.userId === F.staffA1)).toMatchObject({ netMinor: SHARE_BACK, payoutMinor: SHARE_BACK });
    expect((await build(city, current)).statements.find((s) => s.userId === F.staffA1)!.netMinor).toBe(SHARE_BACK);
  });
});

// Last: it changes the company's STAFF rule.
describe("a job finished before a rule change and paid after it", () => {
  const city = F.cityA;

  it("keeps the rule of the day it was first finished, even when reopened after the change; a later job gets the new rule", async () => {
    const before = await finished(city, await dbNow());
    const reopened = await finished(city, await dbNow());

    const rules = (await get("/commission-rules").expect(200)).body as { id: string; role: string }[];
    const change = await dbNow();
    await post(`/commission-rules/${rules.find((r) => r.role === "STAFF")!.id}/end`, { effectiveTo: change.toISOString() }).expect(200);
    await post("/commission-rules", { serviceId: null, role: "STAFF", kind: "PERCENT", rateBps: 2_000, effectiveFrom: change.toISOString() }).expect(201);

    await post(`/jobs/${reopened}/reopen`, { reason: "A window was left open" }).expect(200);
    await owner.job.update({ where: { id: reopened }, data: { status: "DONE", completedAt: await dbNow() } });
    const after = await finished(city, await dbNow());
    for (const jobId of [before, reopened, after]) await cash(await invoice(jobId), TOTAL);

    const run = await build(city, current);
    for (const jobId of [before, reopened]) {
      expect(await linesFor(run, F.staffA1, jobId)).toEqual([["COMMISSION", SHARE]]);
      expect(await linesFor(run, F.staffA2, jobId)).toEqual([["COMMISSION", SHARE]]);
    }
    // 20% of 333,335 = 66,667, split 33,334 (lead) + 33,333.
    expect(await linesFor(run, F.staffA1, after)).toEqual([["COMMISSION", 33_334]]);
    expect(await linesFor(run, F.staffA2, after)).toEqual([["COMMISSION", 33_333]]);
  });
});
