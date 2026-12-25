/**
 * Phase 4b payments through the real HTTP app, migrations and RLS, with a fake signer and a fake provider (no network, no Stripe keys).
 * Covers the security checklist in docs/PAYMENTS.md §14 (API item 12): the signed webhook, replays, tampering, idempotency keys bound to
 * the caller and the target (SEC-43), refund outcomes, the sweeper (SEC-45, SEC-50), audit rows (SEC-48) and quiet logs.
 */
import { randomUUID } from "node:crypto";
import { type INestApplication, Logger } from "@nestjs/common";
import { Payment, PaymentLink, paged, PaymentListItem, ReconciliationReport, Refund } from "@dispatchly/shared";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DbContextService } from "../../src/db/db-context.service.js";
import { refusedCheck } from "../../src/payments/payment-db.js";
import { PAYMENT_MESSAGE_PORT, type PaymentMessageData, PaymentMessagesService } from "../../src/payments/payment-message.js";
import { PAYMENT_PROVIDER } from "../../src/payments/payment-provider.js";
import { PaymentSweeper } from "../../src/payments/payment-sweeper.service.js";
import { toProviderError } from "../../src/payments/stripe-payment-provider.js";
import { WebhooksController } from "../../src/payments/webhooks.controller.js";
import { RATE_LIMIT } from "../../src/common/rate-limit.guard.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { checkoutSession, FakePaymentProvider, fakeStripeKey, fakeWebhookSecret, nowSeconds, refundObject, signature, signHeader, stripeEvent, stripeId } from "../support/fake-stripe.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
const provider = new FakePaymentProvider();
/** Records the message jobs (no Redis). */
const messages = { jobs: [] as PaymentMessageData[], fail: false, async enqueue(d: PaymentMessageData) {
  if (this.fail) throw new Error("redis down");
  this.jobs.push(d);
} };
const secret = fakeWebhookSecret();
const SITE = "https://app.example.test";
const ON = { TRUST_PROXY: "1", CORS_ORIGINS: SITE, STRIPE_SECRET_KEY: fakeStripeKey(), STRIPE_WEBHOOK_SECRET: secret, PAYMENT_RETURN_URL: "https://app.example.test/pay" };
let app: INestApplication;
let close: () => Promise<void>;
const tokens: Record<string, string> = {};
const http = () => request(app.getHttpServer());
/** Each call comes from its own address (TRUST_PROXY=1): this file makes more than the 240 calls a minute one address may. */
let caller = 0;
const from = () => `198.51.${100 + (Math.floor(caller / 250) % 100)}.${(caller++ % 250) + 1}`;
const get = (who: string, url: string) => http().get(url).set("X-Forwarded-For", from()).set("Authorization", `Bearer ${tokens[who]}`);
const post = (who: string, url: string, body: object = {}, key?: string) => {
  const r = http().post(url).set("X-Forwarded-For", from()).set("Authorization", `Bearer ${tokens[who]}`);
  return (key === undefined ? r : r.set("Idempotency-Key", key)).send(body);
};

const CUST = { a: id("cf", 41), b: id("cf", 42) };
const ADDR = { a: id("af", 41), b: id("af", 42) };
const TOTAL = 560_000;
let slot = 0;

async function doneJob(cityId: string): Promise<string> {
  const inA = cityId === F.cityA;
  const start = new Date(Date.UTC(2027, 5, 1, 1, 0) + slot++ * 86_400_000);
  const job = await owner.job.create({
    data: { companyId: F.company, cityId, serviceId: F.svcRegular, customerId: inA ? CUST.a : CUST.b, addressId: inA ? ADDR.a : ADDR.b, scheduledStart: start, scheduledEnd: new Date(start.getTime() + 7_200_000) },
  });
  await owner.job.update({ where: { id: job.id }, data: { status: "IN_PROGRESS", startedAt: start } });
  await owner.job.update({ where: { id: job.id }, data: { status: "DONE", completedAt: new Date(start.getTime() + 3_600_000) } });
  return job.id;
}

interface Inv {
  id: string;
  jobId: string;
  total: number;
}
/** A DONE job with an invoice, sent unless `draft`. */
async function invoice(cityId: string = F.cityA, draft = false): Promise<Inv> {
  const jobId = await doneJob(cityId);
  const made = await post("admin", "/invoices", { jobId, lines: [{ description: "Deep clean", unitPriceMinor: TOTAL, qty: 1 }] }).expect(201);
  if (!draft) await post("admin", `/invoices/${made.body.id}/send`, {}).expect(200);
  return { id: made.body.id, jobId, total: made.body.totalMinor };
}

const link = (who: string, inv: string, key: string = randomUUID(), body: object = {}) => post(who, `/invoices/${inv}/payment-link`, body, key);
const manual = (who: string, inv: string, amountMinor: number, key: string = randomUUID(), over: object = {}) =>
  post(who, `/invoices/${inv}/payments`, { method: "CASH", amountMinor, receivedAt: new Date(Date.now() - 60_000).toISOString(), ...over }, key);
const refund = (who: string, payment: string, amountMinor: number, key: string = randomUUID()) => post(who, `/payments/${payment}/refunds`, { amountMinor, reason: "Customer was not happy" }, key);

/** Posts exact bytes, signed unless a header is given. */
function deliver(event: object | string, header?: string | null) {
  const body = typeof event === "string" ? event : JSON.stringify(event);
  const r = http().post("/webhooks/stripe").set("Content-Type", "application/json; charset=utf-8");
  const h = header === undefined ? signHeader(body, secret) : header;
  return (h === null ? r : r.set("Stripe-Signature", h)).send(body);
}

const stored = (paymentId: string) => owner.payment.findUniqueOrThrow({ where: { id: paymentId } });
const state = async (inv: Inv) => {
  const i = await owner.invoice.findUniqueOrThrow({ where: { id: inv.id }, include: { job: true } });
  return { invoice: i.status, paid: i.paidMinor, job: i.job?.status };
};
const events = (eventId: string) => owner.webhookEvent.count({ where: { eventId } });
const audits = async (entityId: string) =>
  (await owner.auditLog.findMany({ where: { companyId: F.company, entityId }, orderBy: { createdAt: "asc" } })).map((a) => (a.after as { event?: string } | null)?.event).filter(Boolean);
/** Owner only, triggers off: makes a row look older. */
const age = (table: "payments" | "refunds", rowId: string, minutes: number) =>
  owner.$transaction([
    owner.$executeRaw`SET LOCAL session_replication_role = replica`,
    table === "payments"
      ? owner.$executeRaw`UPDATE "payments" SET "createdAt" = now() - make_interval(mins => ${minutes}::int) WHERE "id" = ${rowId}::uuid`
      : owner.$executeRaw`UPDATE "refunds" SET "createdAt" = now() - make_interval(mins => ${minutes}::int) WHERE "id" = ${rowId}::uuid`,
  ]);

/** An invoice with an open pay link and the Stripe ids behind it. */
async function linked(cityId: string = F.cityA) {
  const inv = await invoice(cityId);
  const r = await link("admin", inv.id).expect(201);
  const session = (await stored(r.body.paymentId)).providerRef!;
  return { inv, paymentId: r.body.paymentId as string, session, intent: stripeId("pi") };
}
async function paidByCard() {
  const l = await linked();
  await deliver(stripeEvent("checkout.session.completed", checkoutSession(l.session, l.inv.total, l.intent))).expect(200);
  expect((await stored(l.paymentId)).status).toBe("SUCCEEDED");
  return l;
}

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()).overrideProvider(PAYMENT_PROVIDER).useValue(provider).overrideProvider(PAYMENT_MESSAGE_PORT).useValue(messages), ON));
  for (const [who, name] of [["admin", "Ana Admin"], ["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["sub", "Subi Crew"]] as const) {
    tokens[who] = (await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200)).body.accessToken;
  }
  await owner.customer.createMany({
    data: [
      { id: CUST.a, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 444 0041" },
      { id: CUST.b, companyId: F.company, cityId: F.cityB, name: "Bea Bautista", phone: "0917 444 0042" },
    ],
  });
  await owner.address.createMany({
    data: [
      { id: ADDR.a, companyId: F.company, cityId: F.cityA, customerId: CUST.a, line1: "12 Mabini St", postcode: "6000" },
      { id: ADDR.b, companyId: F.company, cityId: F.cityB, customerId: CUST.b, line1: "1 Bonifacio St", postcode: "7000" },
    ],
  });
});
beforeEach(() => {
  provider.reset();
  messages.jobs = [];
  messages.fail = false;
});
afterAll(async () => {
  await close?.();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("pay links", () => {
  it("charges the invoice's amount due, replays the same key, and hands the open link to another key", async () => {
    const inv = await invoice();
    const key = randomUUID();
    const first = await link("mgrA", inv.id, key).expect(201);
    expect(PaymentLink.parse(first.body)).toMatchObject({ invoiceId: inv.id, amountMinor: inv.total, status: "PENDING", reused: false });
    expect(provider.sessionsCreated).toHaveLength(1);
    expect(provider.sessionsCreated[0]).toMatchObject({ paymentId: first.body.paymentId, amountMinor: inv.total, successUrl: "https://app.example.test/pay/thanks" });

    expect((await link("mgrA", inv.id, key).expect(201)).body).toEqual(first.body);
    const other = await link("admin", inv.id).expect(200);
    expect(other.body).toMatchObject({ paymentId: first.body.paymentId, url: first.body.url, reused: true });
    expect(provider.sessionsCreated).toHaveLength(1);
    expect(await audits(first.body.paymentId)).toEqual(["payment_link.created", "payment_link.reused", "payment_link.reused"]);
  });

  it("takes no amount from the client, needs a key, and is for managers of the city only", async () => {
    const inv = await invoice();
    await link("mgrA", inv.id, randomUUID(), { amountMinor: 1 }).expect(400);
    expect((await post("mgrA", `/invoices/${inv.id}/payment-link`).expect(428)).body.code).toBe("idempotency_key_required");
    await link("mgrA", inv.id, "short").expect(400);
    await link("staff1", inv.id).expect(403);
    await link("sub", inv.id).expect(403);
    await link("mgrB", inv.id).expect(404);
    await link("mgrA", randomUUID()).expect(404);
    expect(provider.sessionsCreated).toHaveLength(0);
  });

  it("refuses a draft and a paid invoice", async () => {
    expect((await link("mgrA", (await invoice(F.cityA, true)).id).expect(409)).body.code).toBe("invoice_not_payable");
    expect((await link("mgrA", (await paidByCard()).inv.id).expect(409)).body.code).toBe("invoice_not_payable");
  });

  it("SEC-43: a key never returns another invoice's link, whoever sends it", async () => {
    const [one, two, inB] = [await invoice(), await invoice(), await invoice(F.cityB)];
    const key = randomUUID();
    const first = await link("mgrA", one.id, key).expect(201);
    expect((await link("mgrA", two.id, key).expect(422)).body.code).toBe("idempotency_key_reused");
    await link("mgrB", one.id, key).expect(404);
    const theirs = await link("mgrB", inB.id, key).expect(201); // another user's key is simply unknown
    expect(theirs.body.paymentId).not.toBe(first.body.paymentId);
    expect(theirs.body.invoiceId).toBe(inB.id);
  });

  it("a Stripe refusal closes the payment; a timeout leaves it for a retry with the same key", async () => {
    const refused = await invoice();
    provider.next = "refuse";
    expect((await link("mgrA", refused.id).expect(503)).body.code).toBe("payments_unavailable");
    expect(await owner.payment.findFirstOrThrow({ where: { invoiceId: refused.id } })).toMatchObject({ status: "FAILED", failureCode: "provider_error" });

    const slow = await invoice();
    const key = randomUUID();
    provider.next = "timeout";
    await link("mgrA", slow.id, key).expect(503);
    const pending = await owner.payment.findFirstOrThrow({ where: { invoiceId: slow.id } });
    expect(pending).toMatchObject({ status: "PENDING", providerRef: null });
    await new Promise((r) => setTimeout(r, 1_100)); // SEC-56: a later retry must still send Stripe the same request
    expect((await link("mgrA", slow.id, key).expect(201)).body.paymentId).toBe(pending.id);
  });

  it("cancels an open link once, and not one the customer already paid", async () => {
    const l = await linked();
    await post("mgrB", `/payments/${l.paymentId}/cancel-link`).expect(404);
    await post("staff1", `/payments/${l.paymentId}/cancel-link`).expect(403);
    provider.sessionState = "complete";
    expect((await post("mgrA", `/payments/${l.paymentId}/cancel-link`).expect(409)).body.code).toBe("payment_state_conflict");
    provider.sessionState = "open";
    provider.expireFails = true; // SEC-55: Stripe still has it open, so the payment must stay open here too
    await post("mgrA", `/payments/${l.paymentId}/cancel-link`).expect(503);
    expect((await stored(l.paymentId)).status).toBe("PENDING");
    provider.expireFails = false;
    expect(Payment.parse((await post("mgrA", `/payments/${l.paymentId}/cancel-link`).expect(200)).body).status).toBe("FAILED");
    await post("mgrA", `/payments/${l.paymentId}/cancel-link`).expect(200);
    expect(await audits(l.paymentId)).toEqual(["payment_link.created", "payment_link.cancelled"]);
    await link("mgrA", l.inv.id).expect(201); // a new link can be made afterwards
  });
});

describe("the Stripe webhook", () => {
  it("demo step 7: a paid checkout pays the invoice and the job, reconciliation says MATCHED, and a replay changes nothing (rule 8)", async () => {
    const l = await linked();
    expect(await state(l.inv)).toEqual({ invoice: "SENT", paid: 0, job: "DONE" });
    const event = stripeEvent("checkout.session.completed", checkoutSession(l.session, l.inv.total, l.intent, { metadata: { invoiceId: randomUUID(), amountMinor: "1" } }));
    expect((await deliver(event).expect(200)).body).toEqual({ received: true });
    const paid = { invoice: "PAID", paid: l.inv.total, job: "PAID" };
    expect(await state(l.inv)).toEqual(paid);
    const row = await stored(l.paymentId);
    expect(row).toMatchObject({ status: "SUCCEEDED", providerIntentRef: l.intent });

    await deliver(event).expect(200);
    const body = JSON.stringify(event);
    await deliver(body, signHeader(body, secret, nowSeconds() - 60)).expect(200); // Stripe's retry: the same event, signed again
    expect(await state(l.inv)).toEqual(paid);
    expect(await stored(l.paymentId)).toEqual(row);
    expect(await events(event.id)).toBe(1);

    const day = new Date().toISOString().slice(0, 10);
    const report = ReconciliationReport.parse((await get("mgrA", "/reconciliation").query({ from: day, to: day, pageSize: 100 }).expect(200)).body);
    expect(report.items.find((r) => r.invoiceId === l.inv.id)).toMatchObject({ state: "MATCHED", mismatches: [] });
  });

  it("the same event delivered several times at once is applied once", async () => {
    const l = await linked();
    const event = stripeEvent("checkout.session.completed", checkoutSession(l.session, l.inv.total, l.intent));
    const answers = await Promise.all(Array.from({ length: 5 }, () => deliver(event)));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await state(l.inv)).toEqual({ invoice: "PAID", paid: l.inv.total, job: "PAID" });
    expect(await events(event.id)).toBe(1);
  });

  it("refuses anything not signed by us, and writes nothing", async () => {
    const l = await linked();
    const event = stripeEvent("checkout.session.completed", checkoutSession(l.session, l.inv.total, l.intent));
    const body = JSON.stringify(event);
    const t = nowSeconds();
    const tries: Array<[string, string, string | null]> = [
      ["tampered body", body.replace(String(l.inv.total), String(l.inv.total + 1)), signHeader(body, secret)],
      ["wrong secret", body, signHeader(body, fakeWebhookSecret())],
      ["no header", body, null],
      ["v0 only", body, `t=${t},v0=${signature(body, secret, t)}`],
      ["duplicated header", body, `${signHeader(body, secret, t)}, ${signHeader(body, secret, t)}`],
      ["too old", body, signHeader(body, secret, t - 302)],
      ["from the future", body, signHeader(body, secret, t + 310)],
    ];
    for (const [name, sent, header] of tries) {
      const r = await deliver(sent, header);
      expect([r.status, r.body.code], name).toEqual([400, "webhook_signature_invalid"]);
    }
    expect(await events(event.id)).toBe(0);
    expect((await state(l.inv)).invoice).toBe("SENT");
  });

  it("answers 200 and applies nothing for live, unhandled and unknown events; 400 for a handled event it cannot read", async () => {
    const l = await linked();
    const live = stripeEvent("checkout.session.completed", checkoutSession(l.session, l.inv.total, l.intent), { livemode: true });
    const unhandled = stripeEvent("customer.created", { id: "cus_1" });
    const unknown = stripeEvent("checkout.session.completed", checkoutSession(stripeId("cs_test"), 100, stripeId("pi")));
    for (const e of [live, unhandled, unknown]) await deliver(e).expect(200);
    expect([await events(live.id), await events(unhandled.id), await events(unknown.id)]).toEqual([0, 0, 1]);
    expect((await deliver(stripeEvent("checkout.session.completed", { id: l.session, object: "checkout.session" })).expect(400)).body.code).toBe("webhook_event_unsupported");
    expect((await state(l.inv)).invoice).toBe("SENT");
  });

  it.each([
    ["amount", { amount_total: 1 }, "amount_mismatch", "AMOUNT_MISMATCH"],
    ["currency", { currency: "usd" }, "currency_mismatch", "CURRENCY_MISMATCH"],
  ])("a wrong %s is never credited: the payment fails and is flagged", async (_what, over, failureCode, kind) => {
    const l = await linked();
    await deliver(stripeEvent("checkout.session.completed", checkoutSession(l.session, l.inv.total, l.intent, over))).expect(200);
    expect(await stored(l.paymentId)).toMatchObject({ status: "FAILED", failureCode });
    expect(await state(l.inv)).toEqual({ invoice: "SENT", paid: 0, job: "DONE" });
    const flags = await get("mgrA", "/reconciliation/anomalies").query({ invoiceId: l.inv.id }).expect(200);
    expect(flags.body.items).toMatchObject([{ kind, paymentId: l.paymentId, resolvedAt: null }]);
  });

  it("an expired event after the payment is stale, and an unpaid link closes", async () => {
    const paid = await paidByCard();
    await deliver(stripeEvent("checkout.session.expired", checkoutSession(paid.session, paid.inv.total, paid.intent, { payment_status: "unpaid" }))).expect(200);
    expect((await state(paid.inv)).invoice).toBe("PAID");
    const open = await linked();
    await deliver(stripeEvent("checkout.session.expired", checkoutSession(open.session, open.inv.total, open.intent, { payment_status: "unpaid", payment_intent: null }))).expect(200);
    expect(await stored(open.paymentId)).toMatchObject({ status: "FAILED", failureCode: "expired" });
  });

  it("two payments claiming one PaymentIntent: 200, the second is flagged and not credited", async () => {
    const [one, two] = [await paidByCard(), await linked()];
    await deliver(stripeEvent("checkout.session.completed", checkoutSession(two.session, two.inv.total, one.intent))).expect(200);
    expect((await state(two.inv)).invoice).toBe("SENT");
    expect(await owner.paymentAnomaly.count({ where: { paymentId: two.paymentId, kind: "DUPLICATE" } })).toBe(1);
  });

  it("SEC-47: a 40 KB signed event passes the front door, 257 KB does not", async () => {
    await deliver(stripeEvent("customer.created", { id: "cus_1", pad: "x".repeat(40_000) })).expect(200);
    await deliver(stripeEvent("customer.created", { id: "cus_1", pad: "x".repeat(257 * 1024) })).expect(413);
  });

  it("SEC-58: other spellings of the path are counted too, and apply nothing", async () => {
    const one = await http().post("/Webhooks/Stripe/").set("Content-Type", "application/json").send("{}");
    expect(one.status).toBe(400);
    const rest = await Promise.all(Array.from({ length: 20 }, () => http().post("/Webhooks/Stripe/").send({})));
    expect(rest.every((r) => r.status === 400)).toBe(true);
    const guard = Reflect.getMetadata(RATE_LIMIT, WebhooksController.prototype.stripe);
    expect(guard).toEqual({ limit: 600, windowSec: 60, onDown: "closed" });
  });

  it("SEC-44: the database refuses a credit the stored event does not support", async () => {
    const l = await linked();
    const db = app.get(DbContextService);
    const eventId = stripeId("evt");
    const at = "2026-12-20T00:00:00.000Z";
    const facts = JSON.stringify({ kind: "CHECKOUT_PAID", sessionId: l.session, intentId: l.intent, amountMinor: 1, currency: "PHP", createdAt: at });
    const forged = JSON.stringify({ action: "PAYMENT_SUCCEEDED", intentId: l.intent, paidAt: at, anomaly: null });
    const err = await db
      .runWithoutContext(async (tx) => {
        await tx.$queryRaw`SELECT app_payment_event_begin('stripe', ${eventId}, 'checkout.session.completed', ${facts}::jsonb) AS r`;
        await tx.$queryRaw`SELECT app_payment_event_apply(${eventId}, ${forged}::jsonb) AS r`;
      })
      .catch((e: unknown) => e);
    expect(refusedCheck(err)).toMatch(/amount differs/);
    expect((await state(l.inv)).invoice).toBe("SENT");
    expect(await events(eventId)).toBe(0);
  });

  it("logs never carry the body, the signature, an email or the pay page address", async () => {
    const lines: string[] = [];
    const take = (...a: unknown[]) => void lines.push(JSON.stringify(a));
    Logger.overrideLogger({ log: take, error: take, warn: take, debug: take, verbose: take, fatal: take });
    try {
      const l = await linked();
      const url = (await stored(l.paymentId)).providerUrl!;
      const event = stripeEvent("checkout.session.completed", checkoutSession(l.session, l.inv.total, l.intent));
      const header = signHeader(JSON.stringify(event), secret);
      await deliver(event, header).expect(200);
      await deliver(`${JSON.stringify(event)} `, header).expect(400);
      await deliver("{not json", signHeader("{not json", secret)).expect(400);
      const all = lines.join("\n");
      expect(all).toContain(event.id);
      for (const s of ["payer@example.test", header.split("v1=")[1]!, url, "customer_details", secret]) expect(all).not.toContain(s);
    } finally {
      Logger.overrideLogger(false);
    }
  });
});

describe("cash and bank payments", () => {
  it("a part payment leaves the job DONE, the rest pays both, and the same key records it once", async () => {
    const inv = await invoice();
    const key = randomUUID();
    const part = await manual("admin", inv.id, 100_000, key).expect(201);
    expect(Payment.parse(part.body)).toMatchObject({ status: "SUCCEEDED", method: "CASH", amountMinor: 100_000 });
    expect(await state(inv)).toEqual({ invoice: "PART_PAID", paid: 100_000, job: "DONE" });
    expect((await manual("admin", inv.id, inv.total).expect(422)).body.code).toBe("payment_exceeds_balance");
    await manual("admin", inv.id, inv.total - 100_000, randomUUID(), { method: "BANK_TRANSFER", reference: "BPI 0042" }).expect(201);
    expect(await state(inv)).toEqual({ invoice: "PAID", paid: inv.total, job: "PAID" });
    expect(await owner.payment.count({ where: { invoiceId: inv.id } })).toBe(2);
    expect(await audits(part.body.id)).toContain("payment.recorded");
  });

  it("the same request sent twice, also at once, is one payment; the key does not work elsewhere", async () => {
    const [inv, other] = [await invoice(), await invoice()];
    const key = randomUUID();
    const receivedAt = new Date(Date.now() - 60_000).toISOString();
    const [a, b] = await Promise.all([manual("admin", inv.id, 5_000, key, { receivedAt }), manual("admin", inv.id, 5_000, key, { receivedAt })]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).toBe(b.body.id);
    expect((await state(inv)).paid).toBe(5_000);
    expect((await manual("admin", inv.id, 6_000, key, { receivedAt }).expect(422)).body.code).toBe("idempotency_key_reused");
    expect((await manual("admin", other.id, 5_000, key, { receivedAt }).expect(422)).body.code).toBe("idempotency_key_reused");
  });

  it("is ADMIN only, never a card, never in the future, and waits for an open card link", async () => {
    const l = await linked();
    await manual("mgrA", l.inv.id, 1_000).expect(403);
    expect((await manual("admin", l.inv.id, 1_000).expect(409)).body.code).toBe("invoice_has_pending_payment");
    const inv = await invoice();
    await manual("admin", inv.id, 1_000, randomUUID(), { method: "CARD" }).expect(400);
    expect((await manual("admin", inv.id, 1_000, randomUUID(), { receivedAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(422)).body.code).toBe("received_at_in_future");
    expect((await manual("admin", inv.id, 1_000, randomUUID(), { receivedAt: "0001-01-01T00:00:00.000Z" }).expect(422)).body.code).toBe("received_at_too_old");
  });
});

describe("refunds", () => {
  it("a card refund is sent once and settled by the webhook; the job stays PAID", async () => {
    const l = await paidByCard();
    const key = randomUUID();
    const first = await refund("admin", l.paymentId, 60_000, key).expect(201);
    expect(Refund.parse(first.body)).toMatchObject({ status: "PENDING", amountMinor: 60_000 });
    expect((await refund("admin", l.paymentId, 60_000, key).expect(201)).body.id).toBe(first.body.id);
    expect(provider.refundsCreated).toHaveLength(1);
    const sent = provider.refunds.get(first.body.id)!;
    await deliver(stripeEvent("refund.updated", refundObject(sent.id, 60_000, l.intent))).expect(200);
    expect(await owner.refund.findUniqueOrThrow({ where: { id: first.body.id } })).toMatchObject({ status: "SUCCEEDED", providerRef: sent.id });
    expect(await state(l.inv)).toEqual({ invoice: "PART_PAID", paid: l.inv.total - 60_000, job: "PAID" });
    expect((await refund("admin", l.paymentId, l.inv.total).expect(422)).body.code).toBe("refund_exceeds_payment");
    expect(await audits(first.body.id)).toEqual(["refund.requested"]);
  });

  it("the webhook may arrive before the reference is stored: one refund, found by our hint", async () => {
    const l = await paidByCard();
    provider.next = "timeout";
    const r = await refund("admin", l.paymentId, 10_000).expect(202);
    const re = stripeId("re");
    await deliver(stripeEvent("refund.created", refundObject(re, 10_000, l.intent, { metadata: { dispatchly_refund_id: r.body.id } }))).expect(200);
    expect(await owner.refund.findMany({ where: { paymentId: l.paymentId } })).toMatchObject([{ id: r.body.id, status: "SUCCEEDED", providerRef: re }]);
  });

  it("a timeout stays PENDING (202) and counts against the balance; the same key tries again; a refusal is FAILED (503)", async () => {
    const l = await paidByCard();
    const key = randomUUID();
    provider.next = "timeout";
    const pending = await refund("admin", l.paymentId, l.inv.total, key).expect(202);
    expect(pending.body.status).toBe("PENDING");
    await refund("admin", l.paymentId, 1).expect((r) => expect([409, 422]).toContain(r.status));
    expect((await refund("admin", l.paymentId, l.inv.total, key).expect(201)).body.id).toBe(pending.body.id);

    const other = await paidByCard();
    provider.next = "refuse";
    expect((await refund("admin", other.paymentId, 1_000).expect(503)).body.code).toBe("payments_unavailable");
    const failed = await owner.refund.findFirstOrThrow({ where: { paymentId: other.paymentId } });
    expect(failed.status).toBe("FAILED");
    expect(await audits(failed.id)).toEqual(["refund.requested", "refund.refused"]);
  });

  it("SEC-54: a rejected Stripe key on a retry never says the refund failed", async () => {
    const l = await paidByCard();
    const key = randomUUID();
    provider.next = "timeout";
    const first = await refund("admin", l.paymentId, 200_000, key).expect(202);
    const real = provider.createRefund;
    provider.createRefund = () => Promise.reject(toProviderError({ type: "StripeAuthenticationError", statusCode: 401 }));
    try {
      expect((await refund("admin", l.paymentId, 200_000, key).expect(202)).body).toMatchObject({ id: first.body.id, status: "PENDING" });
    } finally {
      provider.createRefund = real;
    }
  });

  it("SEC-59: one key used at once on two payments refunds one of them", async () => {
    const [one, two] = [await paidByCard(), await paidByCard()];
    const key = randomUUID();
    const got = await Promise.all([refund("admin", one.paymentId, 100, key), refund("admin", two.paymentId, 100, key)]);
    expect(got.map((r) => [r.status, r.body.code ?? null]).sort()).toEqual([[201, null], [422, "idempotency_key_reused"]]);
    expect(got.find((r) => r.status === 422)!.body.code).toBe("idempotency_key_reused");
    expect(provider.refundsCreated).toHaveLength(1);
  });

  it("SEC-59: one key used at once for links on two invoices makes one link", async () => {
    const [one, two] = [await invoice(), await invoice()];
    const key = randomUUID();
    const got = await Promise.all([link("mgrA", one.id, key), link("mgrA", two.id, key)]);
    expect(got.map((r) => [r.status, r.body.code ?? null]).sort()).toEqual([[201, null], [422, "idempotency_key_reused"]]);
    expect(await owner.payment.count({ where: { invoiceId: { in: [one.id, two.id] } } })).toBe(1);
  });

  it("a cash refund settles at once and reopens the balance", async () => {
    const inv = await invoice();
    const paid = await manual("admin", inv.id, inv.total).expect(201);
    expect((await refund("admin", paid.body.id, inv.total).expect(201)).body.status).toBe("SUCCEEDED");
    expect((await stored(paid.body.id)).status).toBe("REFUNDED");
    expect((await state(inv)).paid).toBe(0);
    expect(provider.refundsCreated).toHaveLength(0);
  });

  it("is ADMIN only, for received money only, and a key is bound to its payment", async () => {
    const [one, two, open] = [await paidByCard(), await paidByCard(), await linked()];
    await refund("mgrA", one.paymentId, 100).expect(403);
    await refund("admin", randomUUID(), 100).expect(404);
    expect((await refund("admin", open.paymentId, 100).expect(409)).body.code).toBe("payment_not_refundable");
    const key = randomUUID();
    await refund("admin", one.paymentId, 100, key).expect(201);
    expect((await refund("admin", two.paymentId, 100, key).expect(422)).body.code).toBe("idempotency_key_reused");
  });
});

describe("the payment received message", () => {
  const rows = (invoiceId: string) => owner.message.findMany({ where: { invoiceId, kind: "PAYMENT_RECEIVED" } });

  it("is queued once per payment after the webhook, and written once", async () => {
    const l = await paidByCard();
    expect(messages.jobs).toEqual([{ companyId: F.company, paymentId: l.paymentId }]);
    const svc = app.get(PaymentMessagesService);
    expect([await svc.write(F.company, l.paymentId), await svc.write(F.company, l.paymentId)]).toEqual([true, false]);
    expect(await rows(l.inv.id)).toMatchObject([{ channel: "SMS", status: "SENT", recipientCustomerId: CUST.a, recipientMasked: "*** *** 0041" }]);
  });

  it("a full Redis outage does not fail the webhook, and the sweep writes the message later", async () => {
    messages.fail = true;
    const l = await paidByCard();
    expect(await rows(l.inv.id)).toEqual([]);
    await app.get(PaymentMessagesService).catchUp();
    await app.get(PaymentMessagesService).catchUp();
    expect(await rows(l.inv.id)).toHaveLength(1);
  });

  it("SEC-62: a payment whose event came days late still gets its message", async () => {
    messages.fail = true;
    const l = await paidByCard();
    await owner.$transaction([
      owner.$executeRaw`SET LOCAL session_replication_role = replica`,
      owner.$executeRaw`UPDATE "payments" SET "paidAt" = now() - interval '4 days' WHERE "id" = ${l.paymentId}::uuid`,
    ]);
    await app.get(PaymentMessagesService).catchUp();
    expect(await rows(l.inv.id)).toHaveLength(1);
  });

  it("is not written for an unpaid link or for another company", async () => {
    const open = await linked();
    const paid = await paidByCard();
    const svc = app.get(PaymentMessagesService);
    expect(await svc.write(F.company, open.paymentId)).toBe(false);
    expect(await svc.write(F.otherCompany, paid.paymentId)).toBe(false);
  });
});

describe("disputes out of order", () => {
  it("QA-4B-01: won and closed before created leaves nothing pending, moves no money, and a refund still works", async () => {
    const l = await paidByCard();
    const dp = stripeId("dp");
    const dispute = (status: string) => ({ id: dp, object: "dispute", amount: l.inv.total, currency: "php", status, payment_intent: l.intent });
    await deliver(stripeEvent("charge.dispute.closed", dispute("won"))).expect(200);
    await deliver(stripeEvent("charge.dispute.created", dispute("needs_response"))).expect(200);
    const rows = await owner.refund.findMany({ where: { paymentId: l.paymentId } });
    expect(rows).toMatchObject([{ kind: "CHARGEBACK", status: "FAILED", providerRef: dp }]);
    expect(await stored(l.paymentId)).toMatchObject({ status: "SUCCEEDED", refundedMinor: 0 });
    await refund("admin", l.paymentId, l.inv.total).expect(201);
  });
});

describe("the sweeper (SEC-45, SEC-50)", () => {
  const sweep = () => app.get(PaymentSweeper).run();

  it("closes a link that never got its session, and leaves a fresh one", async () => {
    const [stale, fresh] = [await invoice(), await invoice()];
    for (const inv of [stale, fresh]) {
      provider.next = "timeout";
      await link("mgrA", inv.id).expect(503);
    }
    const old = await owner.payment.findFirstOrThrow({ where: { invoiceId: stale.id } });
    await age("payments", old.id, 6);
    await sweep();
    expect(await stored(old.id)).toMatchObject({ status: "FAILED", failureCode: "provider_error" });
    expect((await owner.payment.findFirstOrThrow({ where: { invoiceId: fresh.id } })).status).toBe("PENDING");
  });

  it("finishes a refund with an unknown outcome: re-sent while young, looked up when older, failed after a day with nothing at Stripe", async () => {
    const [young, older, lost] = [await paidByCard(), await paidByCard(), await paidByCard()];
    const made: string[] = [];
    for (const l of [young, older, lost]) {
      provider.next = "timeout";
      made.push((await refund("admin", l.paymentId, 1_000).expect(202)).body.id);
    }
    await age("refunds", made[0]!, 2 * 60);
    await age("refunds", made[1]!, 23 * 60 + 30);
    await age("refunds", made[2]!, 25 * 60);
    // Stripe did receive the second one.
    provider.refunds.set(made[1]!, { id: stripeId("re"), amountMinor: 1_000, currency: "php", status: "succeeded", paymentIntent: older.intent, created: nowSeconds(), refundHint: made[1]! });
    provider.refundsCreated = [];
    await sweep();
    expect(provider.refundsCreated.map((r) => r.refundId)).toEqual([made[0]]); // never re-sent after 23 hours
    const status = async (i: number) => (await owner.refund.findUniqueOrThrow({ where: { id: made[i]! } })).status;
    expect([await status(0), await status(1), await status(2)]).toEqual(["SUCCEEDED", "SUCCEEDED", "FAILED"]);
    await sweep(); // nothing left to do
    expect(await owner.refund.count({ where: { id: { in: made } } })).toBe(3);
  });

  it("finds a link past its expiry by itself, once the database can list them (PR #112)", async () => {
    const [{ ok }] = await owner.$queryRaw<[{ ok: boolean }]>`SELECT to_regprocedure('app_card_links_past_expiry(timestamptz,integer)') IS NOT NULL AS ok`;
    const l = await linked();
    await owner.$transaction([
      owner.$executeRaw`SET LOCAL session_replication_role = replica`,
      owner.$executeRaw`UPDATE "payments" SET "createdAt" = now() - interval '25 hours', "providerExpiresAt" = now() - interval '1 hour' WHERE "id" = ${l.paymentId}::uuid`,
    ]);
    provider.sessionState = "expired";
    provider.events = [stripeEvent("checkout.session.expired", checkoutSession(l.session, l.inv.total, l.intent, { payment_status: "unpaid", payment_intent: null }))];
    const report = await sweep();
    expect(report.expiredLinksChecked).toBe(ok ? 1 : 0);
    expect((await stored(l.paymentId)).status).toBe(ok ? "FAILED" : "PENDING");
  });

  it("reads a session at Stripe and applies Stripe's own event for that session only", async () => {
    const l = await linked();
    provider.sessionState = "expired";
    const expired = (session: string, over: object = {}) => stripeEvent("checkout.session.expired", checkoutSession(session, l.inv.total, l.intent, { payment_status: "unpaid", payment_intent: null }), over as Record<string, unknown>);
    provider.events = [expired(stripeId("cs_test")), expired(l.session, { livemode: true })];
    expect(await app.get(PaymentSweeper).resolveSession(l.session)).toBe("no_event");
    expect((await stored(l.paymentId)).status).toBe("PENDING");
    provider.events.push(expired(l.session));
    expect(await app.get(PaymentSweeper).resolveSession(l.session)).toBe("applied");
    expect(await stored(l.paymentId)).toMatchObject({ status: "FAILED", failureCode: "expired" });
  });
});

describe("from a browser on another origin", () => {
  it("the preflight allows Idempotency-Key for our own site and nothing for another", async () => {
    const ask = (origin: string) =>
      http().options(`/invoices/${randomUUID()}/payments`).set("Origin", origin).set("Access-Control-Request-Method", "POST").set("Access-Control-Request-Headers", "authorization,content-type,idempotency-key");
    const ours = await ask(SITE);
    expect(ours.headers["access-control-allow-origin"]).toBe(SITE);
    expect(String(ours.headers["access-control-allow-headers"]).toLowerCase().split(",")).toContain("idempotency-key");
    expect((await ask("https://other.example.test")).headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("lists and reconciliation", () => {
  it("the payments list tells an open dispute from a refund in progress", async () => {
    const l = await paidByCard();
    const dispute = { id: stripeId("dp"), object: "dispute", amount: l.inv.total, currency: "php", status: "needs_response", payment_intent: l.intent };
    await deliver(stripeEvent("charge.dispute.created", dispute)).expect(200);
    const list = paged(PaymentListItem.strict()).parse((await get("admin", "/payments").query({ invoiceId: l.inv.id }).expect(200)).body);
    expect(list.items[0]).toMatchObject({ pendingRefundMinor: 0, pendingDisputeMinor: l.inv.total });
  });

  it("the payments list shows a refund still in progress, and nothing once it settles", async () => {
    const l = await paidByCard();
    const row = async () => paged(PaymentListItem.strict()).parse((await get("admin", "/payments").query({ invoiceId: l.inv.id }).expect(200)).body).items[0]!;
    expect((await row()).pendingRefundMinor).toBe(0);
    provider.next = "timeout";
    const key = randomUUID();
    await refund("admin", l.paymentId, 1_000, key).expect(202);
    expect(await row()).toMatchObject({ status: "SUCCEEDED", pendingRefundMinor: 1_000 });
    await owner.$transaction([
      owner.$executeRaw`SET LOCAL session_replication_role = replica`,
      owner.$executeRaw`UPDATE "refunds" SET "status" = 'FAILED' WHERE "paymentId" = ${l.paymentId}::uuid`,
    ]);
    expect((await row()).pendingRefundMinor).toBe(0);
  });

  it("a manager sees own cities only, whatever cityId says; crew see nothing", async () => {
    const [a, b] = [await linked(F.cityA), await linked(F.cityB)];
    const list = await get("mgrA", "/payments").query({ pageSize: 100 }).expect(200);
    const parsed = paged(PaymentListItem.strict()).parse(list.body); // strict: no provider ids leak
    expect(parsed.items.some((p) => p.id === a.paymentId && p.linkOpen)).toBe(true);
    expect(new Set(parsed.items.map((p) => p.cityId))).toEqual(new Set([F.cityA]));
    expect((await get("mgrA", "/payments").query({ cityId: F.cityB }).expect(200)).body).toEqual({ items: [], total: 0 });
    expect((await get("admin", "/payments").query({ invoiceId: b.inv.id }).expect(200)).body.total).toBe(1);
    const day = new Date().toISOString().slice(0, 10);
    expect((await get("mgrA", "/reconciliation").query({ from: day, to: day, cityId: F.cityB }).expect(200)).body.total).toBe(0);
    for (const url of ["/payments", `/reconciliation?from=${day}&to=${day}`, "/reconciliation/anomalies"]) for (const who of ["staff1", "sub"]) await get(who, url).expect(403);
  });

  it("an ADMIN resolves an anomaly once, with a note", async () => {
    const l = await linked();
    await deliver(stripeEvent("checkout.session.completed", checkoutSession(l.session, 1, l.intent))).expect(200);
    const flag = (await get("admin", "/reconciliation/anomalies").query({ invoiceId: l.inv.id }).expect(200)).body.items[0];
    const url = `/reconciliation/anomalies/${flag.id}/resolve`;
    await post("mgrA", url, { note: "Checked with the bank" }).expect(403);
    await post("admin", url, { note: "" }).expect(400);
    expect((await post("admin", url, { note: "Refunded at Stripe" }).expect(200)).body).toMatchObject({ resolvedById: F.admin, note: "Refunded at Stripe" });
    expect((await post("admin", url, { note: "Refunded at Stripe" }).expect(409)).body.code).toBe("anomaly_already_resolved");
    expect(await audits(flag.id)).toContain("anomaly.resolved");
  });
});

describe("payments off (no Stripe keys)", () => {
  it("boots; card routes and the webhook answer 503; cash still works", async () => {
    const off = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { STRIPE_SECRET_KEY: "", STRIPE_WEBHOOK_SECRET: "", PAYMENT_RETURN_URL: "" });
    try {
      const server = off.app.getHttpServer();
      const token = (await request(server).post("/auth/login").send({ email: emailOf("Ana Admin"), password: PASSWORD, companySlug: F.slug }).expect(200)).body.accessToken;
      const inv = await invoice();
      const card = await paidByCard();
      const send = (path: string, body: object) => request(server).post(path).set("Authorization", `Bearer ${token}`).set("Idempotency-Key", randomUUID()).send(body);
      expect((await send(`/invoices/${inv.id}/payment-link`, {}).expect(503)).body.code).toBe("payments_unavailable");
      // SEC-57: refused, and no refund is kept to be sent later
      await send(`/payments/${card.paymentId}/refunds`, { amountMinor: 100, reason: "Customer was not happy" }).expect(503);
      expect(await owner.refund.count({ where: { paymentId: card.paymentId } })).toBe(0);
      await request(server).post("/webhooks/stripe").set("Content-Type", "application/json").send("{}").expect(503);
      await send(`/invoices/${inv.id}/payments`, { method: "CASH", amountMinor: 100, receivedAt: new Date(Date.now() - 60_000).toISOString() }).expect(201);
      expect(await owner.payment.count({ where: { invoiceId: inv.id, method: "CARD" } })).toBe(0);
    } finally {
      await off.close();
    }
  });
});
