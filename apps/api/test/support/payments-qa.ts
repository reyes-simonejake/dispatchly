/**
 * QA harness for the Phase 4b payment tests: the real HTTP app, migrations and RLS, a fake signer and fake provider (no network, no
 * Stripe keys), and a ledger check that recomputes every balance from the raw rows. Fictional data only.
 */
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import type { TestingModuleBuilder } from "@nestjs/testing";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { expect } from "vitest";
import { PAYMENT_MESSAGE_PORT, type PaymentMessageData } from "../../src/payments/payment-message.js";
import { PAYMENT_PROVIDER } from "../../src/payments/payment-provider.js";
import { RateLimitService } from "../../src/ratelimit/rate-limit.service.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "../integration/app.js";
import { FakeQueue } from "../integration/fake-queue.js";
import { emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "../integration/support.js";
import { checkoutSession, FakePaymentProvider, fakeStripeKey, fakeWebhookSecret, refundObject, signHeader, stripeEvent, stripeId } from "./fake-stripe.js";

export const TOTAL = 560_000;
export const CUST = { a: id("cf", 61), b: id("cf", 62) };
const ADDR = { a: id("af", 61), b: id("af", 62) };
/** A second ADMIN, so "two people at once" is two different users. */
export const ADMIN2 = id("ab", 61);

export type Who = "admin" | "admin2" | "mgrA" | "mgrB" | "staff1" | "sub" | "outsider";

export interface Inv {
  id: string;
  jobId: string;
  total: number;
}
export interface Linked {
  inv: Inv;
  paymentId: string;
  session: string;
  intent: string;
}

/** These suites send far more than one client may in a minute; the limiter itself is tested with the real one. */
const unlimited = { limiter: () => ({ hit: async () => ({ allowed: true, retryAfterSec: 0 }), peek: async () => ({ allowed: true, retryAfterSec: 0 }), reset: async () => {} }), now: () => Date.now() };

export function paymentsHarness() {
  const owner: PrismaClient = ownerClient();
  const provider = new FakePaymentProvider();
  const messages = {
    jobs: [] as PaymentMessageData[],
    async enqueue(d: PaymentMessageData) {
      this.jobs.push(d);
    },
  };
  const secret = fakeWebhookSecret();
  const env = { STRIPE_SECRET_KEY: fakeStripeKey(), STRIPE_WEBHOOK_SECRET: secret, PAYMENT_RETURN_URL: "https://app.example.test/pay" };
  const tokens = {} as Record<Who, string>;
  let app: INestApplication;
  let close: (() => Promise<void>) | undefined;
  let slot = 0;

  /** Boots another app on the same database with the fake provider. `fakeMessages: false` keeps the real BullMQ producer. */
  const boot = (over: Record<string, string> = {}, fakeMessages = true, realLimits = false) =>
    bootApp(
      (b: TestingModuleBuilder) => {
        let base = b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()).overrideProvider(PAYMENT_PROVIDER).useValue(provider);
        if (!realLimits) base = base.overrideProvider(RateLimitService).useValue(unlimited);
        return fakeMessages ? base.overrideProvider(PAYMENT_MESSAGE_PORT).useValue(messages) : base;
      },
      { ...env, ...over },
    );

  const http = () => request(app.getHttpServer());
  const get = (who: Who, url: string) => http().get(url).set("Authorization", `Bearer ${tokens[who]}`);
  const post = (who: Who, url: string, body: object = {}, key?: string) => {
    const r = http().post(url).set("Authorization", `Bearer ${tokens[who]}`);
    return (key === undefined ? r : r.set("Idempotency-Key", key)).send(body);
  };

  async function start(): Promise<INestApplication> {
    await seedFixtures(owner);
    ({ app, close } = await boot());
    const template = await owner.user.findUniqueOrThrow({ where: { id: F.admin } });
    await owner.user.create({ data: { id: ADMIN2, companyId: F.company, email: emailOf("Abe Admin"), name: "Abe Admin", passwordHash: template.passwordHash, role: "ADMIN" } });
    const logins: Array<[Who, string, string]> = [
      ["admin", "Ana Admin", F.slug],
      ["admin2", "Abe Admin", F.slug],
      ["mgrA", "Mia Manager A", F.slug],
      ["mgrB", "Max Manager B", F.slug],
      ["staff1", "Sam Staff One", F.slug],
      ["sub", "Subi Crew", F.slug],
      ["outsider", "Ola Other", F.otherSlug],
    ];
    for (const [who, name, companySlug] of logins) {
      tokens[who] = (await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug }).expect(200)).body.accessToken;
    }
    await owner.customer.createMany({
      data: [
        { id: CUST.a, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 444 0061" },
        { id: CUST.b, companyId: F.company, cityId: F.cityB, name: "Bea Bautista", phone: "0917 444 0062" },
      ],
    });
    await owner.address.createMany({
      data: [
        { id: ADDR.a, companyId: F.company, cityId: F.cityA, customerId: CUST.a, line1: "12 Mabini St", postcode: "6000" },
        { id: ADDR.b, companyId: F.company, cityId: F.cityB, customerId: CUST.b, line1: "1 Bonifacio St", postcode: "7000" },
      ],
    });
    return app;
  }

  async function invoice(cityId: string = F.cityA): Promise<Inv> {
    const inA = cityId === F.cityA;
    const from = new Date(Date.UTC(2028, 0, 1, 1, 0) + slot++ * 86_400_000);
    const job = await owner.job.create({
      data: { companyId: F.company, cityId, serviceId: F.svcRegular, customerId: inA ? CUST.a : CUST.b, addressId: inA ? ADDR.a : ADDR.b, scheduledStart: from, scheduledEnd: new Date(from.getTime() + 7_200_000) },
    });
    await owner.job.update({ where: { id: job.id }, data: { status: "IN_PROGRESS", startedAt: from } });
    await owner.job.update({ where: { id: job.id }, data: { status: "DONE", completedAt: new Date(from.getTime() + 3_600_000) } });
    const made = await post("admin", "/invoices", { jobId: job.id, lines: [{ description: "Deep clean", unitPriceMinor: TOTAL, qty: 1 }] }).expect(201);
    await post("admin", `/invoices/${made.body.id}/send`).expect(200);
    return { id: made.body.id, jobId: job.id, total: made.body.totalMinor };
  }

  const link = (who: Who, inv: string, key: string = randomUUID()) => post(who, `/invoices/${inv}/payment-link`, {}, key);
  const receivedAt = () => new Date(Date.now() - 60_000).toISOString();
  const cash = (who: Who, inv: string, amountMinor: number, key: string = randomUUID(), over: object = {}) =>
    post(who, `/invoices/${inv}/payments`, { method: "CASH", amountMinor, receivedAt: receivedAt(), ...over }, key);
  const refund = (who: Who, payment: string, amountMinor: number, key: string = randomUUID()) =>
    post(who, `/payments/${payment}/refunds`, { amountMinor, reason: "Customer was not happy" }, key);

  /** Signs and posts one event to any app (default: the main one). */
  function deliver(event: object | string, to: INestApplication = app) {
    const body = typeof event === "string" ? event : JSON.stringify(event);
    return request(to.getHttpServer()).post("/webhooks/stripe").set("Content-Type", "application/json; charset=utf-8").set("Stripe-Signature", signHeader(body, secret)).send(body);
  }

  const stored = (paymentId: string) => owner.payment.findUniqueOrThrow({ where: { id: paymentId } });
  const refundsOf = (paymentId: string) => owner.refund.findMany({ where: { paymentId }, orderBy: { createdAt: "asc" } });
  const state = async (inv: Inv) => {
    const i = await owner.invoice.findUniqueOrThrow({ where: { id: inv.id }, include: { job: true } });
    return { invoice: i.status, paid: i.paidMinor, job: i.job?.status };
  };
  const flags = async (paymentId: string) => (await owner.paymentAnomaly.findMany({ where: { paymentId } })).map((a) => a.kind).sort();
  const eventRows = (eventId: string) => owner.webhookEvent.count({ where: { eventId } });

  async function linked(cityId: string = F.cityA): Promise<Linked> {
    const inv = await invoice(cityId);
    const r = await link("admin", inv.id).expect(201);
    return { inv, paymentId: r.body.paymentId as string, session: (await stored(r.body.paymentId)).providerRef!, intent: stripeId("pi") };
  }
  const paidEvent = (l: Linked, over: Record<string, unknown> = {}, type = "checkout.session.completed") =>
    stripeEvent(type, checkoutSession(l.session, l.inv.total, l.intent, over));
  const expiredEvent = (l: Linked) => stripeEvent("checkout.session.expired", checkoutSession(l.session, l.inv.total, l.intent, { payment_status: "unpaid", payment_intent: null, status: "expired" }));
  async function paidByCard(cityId: string = F.cityA): Promise<Linked> {
    const l = await linked(cityId);
    await deliver(paidEvent(l)).expect(200);
    expect((await stored(l.paymentId)).status).toBe("SUCCEEDED");
    return l;
  }
  const refundEvent = (l: Linked, ref: string, amountMinor: number, status = "succeeded", over: Record<string, unknown> = {}, type = "refund.updated") =>
    stripeEvent(type, refundObject(ref, amountMinor, l.intent, { status, ...over }));
  const dispute = (l: Linked, ref: string, amountMinor: number, type: "created" | "closed", status: string) =>
    stripeEvent(`charge.dispute.${type}`, { id: ref, object: "dispute", amount: amountMinor, currency: "php", status, payment_intent: l.intent });

  /** Owner only, triggers off: moves a stored time to simulate the clock. */
  const rewrite = (sql: (tx: PrismaClient) => ReturnType<PrismaClient["$executeRaw"]>) =>
    owner.$transaction([owner.$executeRaw`SET LOCAL session_replication_role = replica`, sql(owner)]);

  /**
   * The money invariant, from the raw rows of the whole fixture company: every amount is an integer, each payment's refunded total is the sum
   * of its SUCCEEDED refunds, refunded plus pending never exceeds the payment, and each invoice's paid amount and status equal the sum of its
   * received payments less refunds.
   */
  async function checkLedger(): Promise<void> {
    const where = { companyId: F.company };
    const [invoices, payments, refunds] = await Promise.all([owner.invoice.findMany({ where }), owner.payment.findMany({ where }), owner.refund.findMany({ where })]);
    const problems: string[] = [];
    const sum = <T>(rows: T[], of: (r: T) => number) => rows.reduce((s, r) => s + of(r), 0);
    for (const p of payments) {
      const own = refunds.filter((r) => r.paymentId === p.id);
      const done = sum(own.filter((r) => r.status === "SUCCEEDED"), (r) => r.amountMinor);
      const pending = sum(own.filter((r) => r.status === "PENDING"), (r) => r.amountMinor);
      if (![p.amountMinor, p.refundedMinor, ...own.map((r) => r.amountMinor)].every(Number.isSafeInteger)) problems.push(`payment ${p.id}: non-integer money`);
      if (p.refundedMinor !== done) problems.push(`payment ${p.id}: refundedMinor ${p.refundedMinor} but refunds say ${done}`);
      if (done + pending > p.amountMinor) problems.push(`payment ${p.id}: refunded ${done} + pending ${pending} exceeds ${p.amountMinor}`);
      const received = p.status === "SUCCEEDED" || p.status === "REFUNDED";
      if (received && (p.status === "REFUNDED") !== (p.refundedMinor === p.amountMinor)) problems.push(`payment ${p.id}: status ${p.status} with ${p.refundedMinor}/${p.amountMinor} refunded`);
      if (!received && own.length > 0) problems.push(`payment ${p.id}: ${p.status} but has refunds`);
    }
    for (const i of invoices) {
      const paid = sum(payments.filter((p) => p.invoiceId === i.id && (p.status === "SUCCEEDED" || p.status === "REFUNDED")), (p) => p.amountMinor - p.refundedMinor);
      if (!Number.isSafeInteger(i.paidMinor) || i.paidMinor !== paid) problems.push(`invoice ${i.number}: paidMinor ${i.paidMinor} but rows say ${paid}`);
      if (paid > i.totalMinor) problems.push(`invoice ${i.number}: overpaid ${paid}/${i.totalMinor}`);
      if (i.status !== "DRAFT" && i.status !== "VOID") {
        const want = paid >= i.totalMinor ? "PAID" : paid === 0 ? "SENT" : "PART_PAID";
        if (i.status !== want) problems.push(`invoice ${i.number}: status ${i.status}, rows say ${want}`);
      }
      if (payments.filter((p) => p.invoiceId === i.id && p.status === "PENDING" && p.method === "CARD").length > 1) problems.push(`invoice ${i.number}: two open card links`);
    }
    expect(problems).toEqual([]);
  }

  return {
    owner, provider, messages, secret, env, tokens, boot, start, http, get, post, invoice, link, cash, refund, receivedAt, deliver,
    stored, refundsOf, state, flags, eventRows, linked, paidByCard, paidEvent, expiredEvent, refundEvent, dispute, rewrite, checkLedger,
    async stop() {
      await close?.();
    },
  };
}
