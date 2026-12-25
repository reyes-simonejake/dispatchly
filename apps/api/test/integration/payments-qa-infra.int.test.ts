/**
 * QA sign-off for Phase 4b payments when the infrastructure misbehaves: the database going away at different points of a webhook, the
 * queue being down or real, the webhook rate limit over HTTP, and a wrong decision reaching the database (case 18). Needs a test Redis at
 * REDIS_URL for the real-queue case.
 */
import { randomUUID } from "node:crypto";
import type * as Shared from "@dispatchly/shared";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentMessagesService } from "../../src/payments/payment-message.js";
import { dbProxy } from "../support/db-proxy.js";
import { type Linked, paymentsHarness } from "../support/payments-qa.js";
import { cleanup, F } from "./support.js";

const forced = vi.hoisted(() => ({ decision: null as unknown }));
vi.mock("@dispatchly/shared", async (original) => {
  const real = await original<typeof Shared>();
  return {
    ...real,
    decidePaymentEvent: (...args: Parameters<typeof real.decidePaymentEvent>) => {
      const next = forced.decision;
      forced.decision = null;
      return (next as ReturnType<typeof real.decidePaymentEvent> | null) ?? real.decidePaymentEvent(...args);
    },
  };
});

const h = paymentsHarness();
const { owner } = h;
let app: Awaited<ReturnType<typeof h.start>>;

beforeAll(async () => {
  app = await h.start();
});
beforeEach(() => {
  h.provider.reset();
  h.messages.jobs = [];
});
afterEach(() => h.checkLedger());
afterAll(async () => {
  await h.stop();
  await cleanup(owner);
  await owner.$disconnect();
});

const messageRows = (l: Linked) => owner.message.count({ where: { invoiceId: l.inv.id, kind: "PAYMENT_RECEIVED" } });
const untouched = async (l: Linked, eventId: string) => {
  expect(await h.eventRows(eventId)).toBe(0);
  expect((await h.stored(l.paymentId)).status).toBe("PENDING");
  expect(await h.state(l.inv)).toEqual({ invoice: "SENT", paid: 0, job: "DONE" });
};
const paidOnce = async (l: Linked, eventId: string) => {
  expect(await h.eventRows(eventId)).toBe(1);
  expect(await h.state(l.inv)).toEqual({ invoice: "PAID", paid: l.inv.total, job: "PAID" });
  expect(await owner.payment.count({ where: { invoiceId: l.inv.id } })).toBe(1);
};

describe("database outage (case 11): 503, then Stripe's redelivery applies once", () => {
  let proxy: Awaited<ReturnType<typeof dbProxy>>;
  let viaProxy: Awaited<ReturnType<typeof h.boot>>;
  beforeAll(async () => {
    proxy = await dbProxy(process.env.API_DATABASE_URL || process.env.DATABASE_URL!);
    viaProxy = await h.boot({ DATABASE_URL: proxy.url });
  });
  beforeEach(() => proxy.restore());
  afterAll(async () => {
    proxy.restore();
    await viaProxy?.close();
    await proxy?.close();
  });

  const redeliver = async (l: Linked, event: { id: string }) => {
    proxy.restore();
    await h.deliver(event, viaProxy.app).expect(200);
    await h.deliver(event, viaProxy.app).expect(200);
    await paidOnce(l, event.id);
  };

  it("the database is unreachable", async () => {
    const l = await h.linked();
    const event = h.paidEvent(l);
    proxy.cut();
    for (let i = 0; i < 2; i++) expect((await h.deliver(event, viaProxy.app)).status).toBe(503);
    await untouched(l, event.id);
    await redeliver(l, event);
  });

  it("the connection drops after begin, before apply: nothing is left behind", async () => {
    const l = await h.linked();
    const event = h.paidEvent(l);
    proxy.cutBefore('"action":"PAYMENT_SUCCEEDED"'); // the decision, bound only by the apply call
    const answer = await h.deliver(event, viaProxy.app);
    expect(proxy.hits.cut).toBe(1);
    expect(answer.status).toBe(503);
    await untouched(l, event.id);
    await redeliver(l, event);
  });

  it("the commit succeeds but its answer is lost: redelivery changes nothing and the message is written once", async () => {
    const l = await h.linked();
    const event = h.paidEvent(l);
    proxy.loseCommitAfter('"action":"PAYMENT_SUCCEEDED"');
    const answer = await h.deliver(event, viaProxy.app);
    expect(proxy.hits.lostCommit).toBe(1);
    expect(answer.status).toBeGreaterThanOrEqual(500); // Stripe must retry
    await vi.waitFor(async () => expect((await h.stored(l.paymentId)).status).toBe("SUCCEEDED"));
    await redeliver(l, event);
    const messages = app.get(PaymentMessagesService);
    await messages.catchUp();
    await messages.catchUp();
    expect(await messageRows(l)).toBe(1);
  });
});

describe("a decision the stored facts do not support (case 18)", () => {
  it("answers 500, changes nothing, and the redelivery applies the right decision", async () => {
    const l = await h.linked();
    const event = h.paidEvent(l, { amount_total: l.inv.total - 1 });
    forced.decision = { action: "PAYMENT_SUCCEEDED", intentId: l.intent, paidAt: new Date(event.created * 1000), anomaly: null };
    const answer = await h.deliver(event);
    expect(forced.decision).toBeNull();
    expect([answer.status, answer.body.code]).toEqual([500, "internal_error"]);
    await untouched(l, event.id);
    await h.deliver(event).expect(200);
    expect(await h.stored(l.paymentId)).toMatchObject({ status: "FAILED", failureCode: "amount_mismatch" });
  });
});

describe("the payment received message, exactly once", () => {
  it("with the real queue and worker: one row after ten deliveries and a catch-up", async () => {
    const prefix = `qa4b${randomUUID().slice(0, 8)}`;
    const real = await h.boot({ QUEUE_WORKER_ENABLED: "true", QUEUE_PREFIX: prefix, REDIS_URL: process.env.REDIS_URL! }, false);
    try {
      const l = await h.linked();
      const event = h.paidEvent(l);
      await Promise.all(Array.from({ length: 10 }, () => h.deliver(event, real.app).expect(200)));
      await vi.waitFor(async () => expect(await messageRows(l)).toBe(1), { timeout: 10_000, interval: 100 });
      const messages = real.app.get(PaymentMessagesService);
      await Promise.all([messages.catchUp(), messages.catchUp(), messages.write(F.company, l.paymentId)]);
      expect(await messageRows(l)).toBe(1);
    } finally {
      await real.close();
      await h.boot({ QUEUE_PREFIX: "bull", QUEUE_WORKER_ENABLED: "false" }).then((a) => a.close()); // put the env back for later boots
    }
  });

  it("with the queue down: the webhook still answers at once, and concurrent catch-ups write one message", async () => {
    const down = await h.boot({ REDIS_URL: "redis://127.0.0.1:1", QUEUE_PREFIX: "bull", QUEUE_WORKER_ENABLED: "false" }, false);
    try {
      const l = await h.linked();
      const started = performance.now();
      await h.deliver(h.paidEvent(l), down.app).expect(200);
      expect(performance.now() - started).toBeLessThan(2_500);
      await paidOnce(l, (await owner.webhookEvent.findFirstOrThrow({ where: { lockedPaymentId: l.paymentId } })).eventId);
      expect(await messageRows(l)).toBe(0);
      const messages = down.app.get(PaymentMessagesService);
      await Promise.all([messages.catchUp(), messages.catchUp(), messages.catchUp()]);
      expect(await messageRows(l)).toBe(1);
    } finally {
      await down.close();
    }
  });
});

describe("webhook rate limit over HTTP (case 21)", () => {
  it("600 a minute per client, then 429 before the body is read", async () => {
    const limited = await h.boot({ QUEUE_WORKER_ENABLED: "false", QUEUE_PREFIX: "bull" }, true, true);
    try {
      const server = limited.app.getHttpServer();
      const send = (body: string) => request(server).post("/webhooks/stripe").set("Content-Type", "application/json").send(body);
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) statuses.push(...(await Promise.all(Array.from({ length: 50 }, () => send("{}").then((r) => r.status)))));
      expect(new Set(statuses)).toEqual(new Set([400]));
      expect((await send("{}")).status).toBe(429);
      expect((await send(JSON.stringify({ pad: "x".repeat(300 * 1024) }))).status).toBe(429); // 413 would mean the body was read first
      const l = await h.linked();
      const event = h.paidEvent(l);
      await h.deliver(event, limited.app).expect(429);
      await untouched(l, event.id);
      await h.deliver(event).expect(200);
    } finally {
      await limited.close();
    }
  });
});
