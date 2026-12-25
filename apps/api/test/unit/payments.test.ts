/** Phase 4b payments: the pure pieces and the webhook's front door. The database and HTTP behaviour is in test/integration/payments.int.test.ts. */
import Stripe from "stripe";
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { mapDatabaseError } from "../../src/common/db-errors.js";
import { loadConfig, paymentReturnUrlProblem, paymentReturnUrls } from "../../src/config/env.js";
import type { DbContextService } from "../../src/db/db-context.service.js";
import { linkExpiresAt, needsSession } from "../../src/payments/pay-links.service.js";
import { refusedCheck } from "../../src/payments/payment-db.js";
import { DecisionRefusedError, PaymentEventService } from "../../src/payments/payment-event.service.js";
import { buildPaymentReceivedMessage } from "../../src/payments/payment-message.js";
import { PaymentListQuery } from "@dispatchly/shared";
import { DisabledPaymentProvider, ProviderError } from "../../src/payments/payment-provider.js";
import { pickSessionEvent, sweptRefundEvent } from "../../src/payments/payment-sweeper.service.js";
import { createPaymentProvider } from "../../src/payments/payments.module.js";
import { cityScope, utcDayRange } from "../../src/payments/reconciliation.service.js";
import { canonicalJson, parseIdempotencyKey, requestHash } from "../../src/payments/request-hash.js";
import { checkoutSessionParams, sessionState, StripePaymentProvider, toProviderError } from "../../src/payments/stripe-payment-provider.js";
import { isWebhookRequest, webhookFrontDoor } from "../../src/payments/webhook-front-door.js";
import { verifyStripeWebhook } from "../../src/payments/webhook-verify.js";
import type { SharedLimiter } from "../../src/ratelimit/rate-limit.service.js";
import { fakeStripeKey, fakeWebhookSecret, nowSeconds, signature, signHeader } from "../support/fake-stripe.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const T = 1_797_000_000;

describe("request hash (SEC-43)", () => {
  it("ignores key order and undefined, keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: undefined } })).toBe('{"a":{"d":[2,1]},"b":1}');
    expect(requestHash("post", "/x/{id}", A, { a: 1, b: 2 })).toBe(requestHash("POST", "/x/{id}", A.toUpperCase(), { b: 2, a: 1 }));
  });
  it("differs by route, target and body even when the body is empty", () => {
    const base = requestHash("POST", "/invoices/{id}/payment-link", A, {});
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(requestHash("POST", "/invoices/{id}/payment-link", B, {})).not.toBe(base);
    expect(requestHash("POST", "/invoices/{id}/payments", A, {})).not.toBe(base);
    expect(requestHash("POST", "/invoices/{id}/payment-link", A, { amountMinor: 1 })).not.toBe(base);
  });
  it.each([[undefined, 428], ["", 428], ["short", 400], ["has spaces in it", 400], [["aaaaaaaa", "bbbbbbbb"], 400]])("Idempotency-Key %j -> %i", (key, status) => {
    let got: unknown;
    try {
      parseIdempotencyKey(key as string);
    } catch (err) {
      got = (err as { getStatus(): number }).getStatus();
    }
    expect(got).toBe(status);
  });
});

describe("webhook signature", () => {
  // Stripe's own check inside constructEvent reads the real clock, so these cases use it too.
  const T = nowSeconds();
  const secret = fakeWebhookSecret();
  const body = Buffer.from('{"id":"evt_1","n":1}');
  const check = (b: unknown, header: string | undefined, now = T) => verifyStripeWebhook(b, header, secret, 300, now);

  it("accepts the exact bytes, up to the tolerance", () => {
    expect(check(body, signHeader(body, secret, T))).toEqual({ ok: true, json: { id: "evt_1", n: 1 } });
    expect(check(body, signHeader(body, secret, T - 290))).toMatchObject({ ok: true });
  });
  it.each([
    ["one byte changed", () => check(Buffer.from('{"id":"evt_1","n":2}'), signHeader(body, secret, T)), "signature"],
    ["another secret", () => check(body, signHeader(body, fakeWebhookSecret(), T)), "signature"],
    ["301 s old", () => check(body, signHeader(body, secret, T - 301)), "timestamp"],
    ["301 s ahead", () => check(body, signHeader(body, secret, T + 301)), "timestamp"],
    ["no header", () => check(body, undefined), "header"],
    ["v0 only", () => check(body, `t=${T},v0=${signature(body, secret, T)}`), "header"],
    ["two timestamps", () => check(body, `${signHeader(body, secret, T)}, ${signHeader(body, secret, T)}`), "header"],
    ["a parsed body", () => check({ id: "evt_1" }, signHeader(body, secret, T)), "body"],
    ["an empty body", () => check(Buffer.alloc(0), signHeader(body, secret, T)), "body"],
  ])("refuses %s", (_name, run, reason) => {
    expect(run()).toEqual({ ok: false, reason });
  });
  it("checks header and timestamp before any crypto runs", () => {
    const construct = vi.fn();
    verifyStripeWebhook(body, signHeader(body, secret, T - 999), secret, 300, T, construct);
    expect(construct).not.toHaveBeenCalled();
  });
});

describe("the webhook front door (SEC-47)", () => {
  const appWith = (limiter: SharedLimiter | null) => {
    const app = express();
    app.use(webhookFrontDoor(limiter));
    app.use(express.json({ limit: "32kb" }));
    app.post("/webhooks/stripe", (req, res) => void res.json({ raw: Buffer.isBuffer(req.body), size: (req.body as Buffer).length }));
    app.post("/other", (req, res) => void res.json({ raw: Buffer.isBuffer(req.body) }));
    return app;
  };
  const limiter = (hit: () => Promise<{ allowed: boolean; retryAfterSec: number }>) => ({ hit: vi.fn(hit) }) as unknown as SharedLimiter;
  const open = () => limiter(async () => ({ allowed: true, retryAfterSec: 0 }));
  const send = (app: express.Express, path: string, body: string) => request(app).post(path).set("Content-Type", "application/json").send(body);

  it("matches exactly POST /webhooks/stripe", () => {
    expect(isWebhookRequest("POST", "/webhooks/stripe?x=1")).toBe(true);
    for (const [m, u] of [["GET", "/webhooks/stripe"], ["POST", "/webhooks/stripe/"], ["POST", "/webhooks/stripe/x"], ["POST", "/webhooks"]] as const) expect(isWebhookRequest(m, u), `${m} ${u}`).toBe(false);
  });
  it("keeps the raw bytes above the 32 KB JSON limit and refuses more than 256 KB", async () => {
    const app = appWith(open());
    const body = JSON.stringify({ pad: "x".repeat(40_000) });
    expect((await send(app, "/webhooks/stripe", body).expect(200)).body).toEqual({ raw: true, size: body.length });
    expect((await send(app, "/webhooks/stripe", JSON.stringify({ pad: "x".repeat(257 * 1024) })).expect(413)).body.code).toBe("payload_too_large");
  });
  it("leaves every other route to the JSON parser and never counts it", async () => {
    const l = open();
    expect((await send(appWith(l), "/other", "{}").expect(200)).body).toEqual({ raw: false });
    expect(l.hit).not.toHaveBeenCalled();
  });
  it("answers 429 over the limit, and 503 when the limiter cannot count", async () => {
    const blocked = await send(appWith(limiter(async () => ({ allowed: false, retryAfterSec: 7 }))), "/webhooks/stripe", "{}").expect(429);
    expect(blocked.headers["retry-after"]).toBe("7");
    await send(appWith(limiter(() => Promise.reject(new Error("down")))), "/webhooks/stripe", "{}").expect(503);
    await send(appWith(null), "/webhooks/stripe", "{}").expect(503);
  });
});

describe("Stripe adapter", () => {
  it("asks for one card payment of the stored amount, in PHP, with nothing that could change it", () => {
    const p = checkoutSessionParams({ paymentId: A, invoiceNumber: "INV-000123", amountMinor: 560_000, expiresAt: T, successUrl: "https://app.example.test/pay/thanks", cancelUrl: "https://app.example.test/pay/cancelled" });
    expect(p).toEqual({
      mode: "payment",
      allowed_payment_method_types: ["card"],
      line_items: [{ quantity: 1, price_data: { currency: "php", unit_amount: 560_000, product_data: { name: "Invoice INV-000123" } } }],
      client_reference_id: A,
      metadata: { dispatchly_payment_id: A },
      expires_at: T,
      success_url: "https://app.example.test/pay/thanks",
      cancel_url: "https://app.example.test/pay/cancelled",
      adaptive_pricing: { enabled: false },
    });
  });
  it.each([
    ["StripeInvalidRequestError", 400, "refused"],
    ["StripeCardError", 402, "refused"],
    ["StripeAuthenticationError", 401, "unknown"],
    ["StripePermissionError", 403, "unknown"],
    ["StripeInvalidRequestError", 409, "unknown"],
    ["StripeRateLimitError", 429, "unknown"],
    ["StripeConnectionError", undefined, "unknown"],
    ["StripeAPIError", 500, "unknown"],
  ])("%s %s is %s", (type, statusCode, outcome) => {
    expect(toProviderError({ type, statusCode }).outcome).toBe(outcome);
  });
  it("keeps only type, code and request id of an error", () => {
    const pe = toProviderError({ type: "StripeCardError", statusCode: 402, code: "card_declined", requestId: "req_abc", message: "payer@example.test", raw: { email: "payer@example.test" } });
    expect(JSON.stringify([pe.toLog(), pe.message, { ...pe }])).not.toContain("payer@");
    expect(pe.toLog()).toEqual({ outcome: "refused", type: "StripeCardError", code: "card_declined", requestId: "req_abc" });
  });
  it("an unknown session status is an unknown outcome, never expired or complete", () => {
    expect(sessionState("open")).toBe("open");
    for (const s of [null, "something_new"]) expect(() => sessionState(s)).toThrow(ProviderError);
  });
  it("is used only when payments are on", () => {
    expect(createPaymentProvider({ PAYMENTS_ENABLED: true, STRIPE_SECRET_KEY: fakeStripeKey() })).toBeInstanceOf(StripePaymentProvider);
    expect(createPaymentProvider({ PAYMENTS_ENABLED: false, STRIPE_SECRET_KEY: undefined })).toBeInstanceOf(DisabledPaymentProvider);
  });
});

describe("payment settings (docs/PAYMENTS.md §11)", () => {
  const base = { NODE_ENV: "test", DATABASE_URL: "postgresql://x@localhost/x", JWT_ACCESS_SECRET: "unit-test-secret-0123456789abcdef", JWT_REFRESH_SECRET: "unit-test-refresh-0123456789abcdefgh", REDIS_URL: "redis://localhost:6379" };
  const on = () => ({ ...base, STRIPE_SECRET_KEY: fakeStripeKey(), STRIPE_WEBHOOK_SECRET: fakeWebhookSecret(), PAYMENT_RETURN_URL: "https://app.example.test/pay" });

  it("both keys empty: payments off, and it boots", () => {
    expect(loadConfig({ ...base, STRIPE_SECRET_KEY: "", STRIPE_WEBHOOK_SECRET: "" })).toMatchObject({ PAYMENTS_ENABLED: false, STRIPE_WEBHOOK_TOLERANCE_SECONDS: 300 });
  });
  it("both test keys and a return URL: payments on", () => {
    expect(loadConfig(on()).PAYMENTS_ENABLED).toBe(true);
  });
  it("refuses half a configuration, a live key, a zero tolerance and a missing return URL, without echoing the key", () => {
    const live = ["sk", "live", "abcdef0123456789"].join("_");
    expect(() => loadConfig({ ...on(), STRIPE_WEBHOOK_SECRET: "" })).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(() => loadConfig({ ...on(), STRIPE_SECRET_KEY: "" })).toThrow(/STRIPE_SECRET_KEY/);
    expect(() => loadConfig({ ...on(), PAYMENT_RETURN_URL: "" })).toThrow(/PAYMENT_RETURN_URL/);
    expect(() => loadConfig({ ...on(), STRIPE_WEBHOOK_TOLERANCE_SECONDS: "0" })).toThrow(/TOLERANCE/);
    let message = "";
    try {
      loadConfig({ ...on(), STRIPE_SECRET_KEY: live });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/STRIPE_SECRET_KEY/);
    expect(message).not.toContain(live);
  });
  it.each(["http://app.example.test/pay", "/pay", "https://u:p@app.example.test/", "https://app.example.test/?a=1", "https://app.example.test/#x"])("refuses the return URL %s", (url) => {
    expect(paymentReturnUrlProblem(url)).not.toBeNull();
  });
  it("builds the return pages from the setting only", () => {
    expect(paymentReturnUrlProblem("http://localhost:5173/pay")).toBeNull();
    expect(paymentReturnUrls("https://app.example.test/pay/")).toEqual({ successUrl: "https://app.example.test/pay/thanks", cancelUrl: "https://app.example.test/pay/cancelled" });
  });
});

describe("database refusals", () => {
  const raw = (state: string, text: string) => Object.assign(new Error(`Raw query failed. Code: \`${state}\`. Message: \`${text}\``), { code: "P2010", meta: { code: state, message: text } });
  it.each([
    ["23514", `invoice ${A} is not payable`, 409, "invoice_not_payable"],
    ["23514", `invoice ${A} has a pending payment: a card link is open, so no manual payment can be recorded until it is paid, expires or is cancelled`, 409, "invoice_has_pending_payment"],
    ["23514", `invoice ${A} has a pending payment: the open link is about to expire, try again in a few minutes`, 409, "invoice_has_pending_payment"],
    ["23514", `refund of 500 exceeds the 100 left to refund on payment ${A}`, 422, "refund_exceeds_payment"],
    ["23514", `payment ${A} is not open: it is SUCCEEDED`, 409, "payment_state_conflict"],
    ["23514", `payment ${A} is not an open card payment waiting for its session`, 409, "payment_state_conflict"],
    ["23514", `payment anomaly ${A} is already resolved and cannot change`, 409, "anomaly_already_resolved"],
    ["22023", "idempotency key reused", 422, "idempotency_key_reused"],
    ["42501", "not allowed", 404, "not_found"],
  ])("%s %s -> %i %s", (state, text, status, code) => {
    const mapped = mapDatabaseError(raw(state, text));
    expect(mapped).toMatchObject({ status, code });
    expect(mapped!.detail).not.toContain(A);
  });
  it("SEC-59, SEC-60: a key raced onto two targets is 422; an unreachable database is 503", () => {
    const p2002 = (target: string[]) => Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta: { modelName: "Refund", target } });
    expect(mapDatabaseError(p2002(["companyId", "createdById", "idempotencyKey"]))).toMatchObject({ status: 422, code: "idempotency_key_reused" });
    expect(mapDatabaseError(p2002(["providerRef"]))).toMatchObject({ status: 409, code: "unique_violation" });
    expect(mapDatabaseError(Object.assign(new Error("Can't reach database server"), { name: "PrismaClientInitializationError" }))).toMatchObject({ status: 503, code: "db_unavailable" });
  });
  it("the 4a void refusal keeps its own words", () => {
    expect(mapDatabaseError(raw("23514", `invoice ${A} has a pending payment: it cannot be voided until the payment succeeds or fails`))?.detail).toMatch(/void/);
  });
  it("a refused decision becomes DecisionRefusedError; any other error passes through", async () => {
    expect(refusedCheck(raw("42501", "payment event evt_1 decision refused: amount differs from the stored payment"))).toBe("amount differs from the stored payment");
    expect(refusedCheck(new Error("connection reset"))).toBeNull();
    const event = { kind: "INTENT_FAILED", intentId: "pi_1", occurredAt: new Date(T * 1000) } as const;
    const failing = (err: unknown) => new PaymentEventService({ runWithoutContext: () => Promise.reject(err) } as unknown as DbContextService, { enqueue: async () => undefined }).process("evt_1", "payment_intent.payment_failed", event);
    await expect(failing(raw("42501", "payment event evt_1 decision refused: shape"))).rejects.toBeInstanceOf(DecisionRefusedError);
    const down = new Error("down");
    await expect(failing(down)).rejects.toBe(down);
  });
});

describe("the payment received message", () => {
  const base = { companyName: "Fixture Co", invoiceNumber: "INV-000123", amountMinor: 560_000, email: null, phone: null };
  it("goes by e-mail, else SMS, else is skipped with a reason; the address is masked", () => {
    const mail = buildPaymentReceivedMessage({ ...base, email: "teresa@example.test", phone: "0917 444 0041" });
    expect(mail).toMatchObject({ channel: "EMAIL", status: "SENT", recipientMasked: "te***@example.test" });
    expect(mail.body).toContain("INV-000123");
    expect(buildPaymentReceivedMessage({ ...base, phone: "0917 444 0041" })).toMatchObject({ channel: "SMS", subject: null, recipientMasked: "*** *** 0041" });
    expect(buildPaymentReceivedMessage(base)).toMatchObject({ status: "SKIPPED", failureReason: expect.any(String) });
  });
});

describe("reconciliation dates", () => {
  it("QA-4B-03: the last day of year 9999 stays a date the database accepts", () => {
    expect(utcDayRange("9999-12-01", "9999-12-31").lt.toISOString()).toBe("9999-12-31T23:59:59.999Z");
  });
  it("a date that does not exist is refused by the contract, not by the database", () => {
    for (const from of ["2026-13-01", "2026-02-31", "2026-00-10"]) expect(PaymentListQuery.safeParse({ from }).success).toBe(false);
    for (const from of ["2028-02-29", "9999-12-31"]) expect(PaymentListQuery.safeParse({ from }).success).toBe(true);
  });
});

describe("sweeper and link rules", () => {
  const session = "cs_test_1";
  const ev = (over: object = {}, id = session) => ({ livemode: false, type: "checkout.session.expired", data: { object: { id } }, ...over });
  it("keeps only a test-mode event of the asked type about this very session", () => {
    const good = ev();
    expect(pickSessionEvent([null, ev({ livemode: true }), ev({}, "cs_test_2"), ev({ type: "checkout.session.completed" }), good], "checkout.session.expired", session)).toBe(good);
    expect(pickSessionEvent([ev({ livemode: undefined })], "checkout.session.expired", session)).toBeNull();
  });
  it("SEC-61: looks through every page of Stripe's events, 30 days back, and stops at the match", async () => {
    const urls: URL[] = [];
    const page = (n: number) => Array.from({ length: 100 }, (_, i) => ({ id: `evt_${n}_${i}`, object: "event" }));
    const fetchFn = async (url: string | URL | Request) => {
      urls.push(new URL(String(url)));
      return new Response(JSON.stringify({ object: "list", url: "/v1/events", has_more: true, data: page(urls.length) }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const p = new StripePaymentProvider(fakeStripeKey());
    Object.assign(p, { stripe: new Stripe(fakeStripeKey(), { httpClient: Stripe.createFetchHttpClient(fetchFn as typeof fetch), telemetry: false }) });
    expect(await p.findEvent("checkout.session.completed", (e) => (e as { id: string }).id === "evt_3_50")).toMatchObject({ id: "evt_3_50" });
    expect(urls.map((u) => u.searchParams.get("starting_after"))).toEqual([null, "evt_1_99", "evt_2_99"]);
    const since = Number(urls[0]!.searchParams.get("created[gte]"));
    expect(Math.abs(nowSeconds() - 30 * 86_400 - since)).toBeLessThan(10);
    urls.length = 0;
    expect(await p.findEvent("checkout.session.completed", () => false)).toBeNull(); // gives up at the limit
    expect(urls).toHaveLength(100);
  });
  it("a refund found at Stripe gets a stable event id and is dropped when it is for another payment", () => {
    const r = { id: "re_1", amountMinor: 100, currency: "php", status: "succeeded", paymentIntent: "pi_1", created: T, refundHint: A };
    expect(sweptRefundEvent(r, { refundId: A, paymentIntent: "pi_1" })).toMatchObject({ eventId: "evt_sweep_re_1_succeeded", event: { kind: "REFUND", currency: "PHP", status: "SUCCEEDED", refundHint: A } });
    expect(sweptRefundEvent(r, { refundId: A, paymentIntent: "pi_2" })).toBeNull();
  });
  it("calls Stripe again only for a young PENDING payment with no session (SEC-50)", () => {
    const now = T * 1000;
    const p = { status: "PENDING" as const, providerRef: null, createdAt: new Date(now - 60_000).toISOString() };
    expect(needsSession(p, now)).toBe(true);
    expect(needsSession({ ...p, createdAt: new Date(now - 23 * 3_600_000).toISOString() }, now)).toBe(false);
    expect(needsSession({ ...p, providerRef: session }, now)).toBe(false);
    expect(needsSession({ ...p, status: "FAILED" }, now)).toBe(false);
    expect(linkExpiresAt(now)).toBeLessThan(T + 24 * 3600);
  });
  it("a manager's reads stay in their own cities whatever they ask for", () => {
    const mgr = { role: "CITY_MANAGER", cityIds: [A] } as unknown as Parameters<typeof cityScope>[0];
    expect(cityScope(mgr, undefined)).toEqual({ cityId: { in: [A] } });
    expect(cityScope(mgr, B)).toEqual({ cityId: { in: [] } });
    expect(utcDayRange("2026-12-31", "2026-12-31")).toEqual({ gte: new Date("2026-12-31T00:00:00Z"), lt: new Date("2027-01-01T00:00:00Z") });
  });
});
