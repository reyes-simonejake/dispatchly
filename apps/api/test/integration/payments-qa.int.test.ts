/**
 * QA sign-off for Phase 4b payments (handoffs/2026-12-25-backend-to-qa-phase4b-api.md, cases 1 to 25 of the 2026-12-19 handoff), written
 * independently of payments.int.test.ts. After every test the balances of every invoice are recomputed from the raw payment and refund rows.
 * A test marked `it.fails` is a known bug: it asserts the CORRECT behaviour and turns red once the bug is fixed (then drop the marker).
 */
import { randomUUID } from "node:crypto";
import { paged, Payment, PaymentAnomaly, PaymentLink, PaymentListItem, ReconciliationReport, Refund } from "@dispatchly/shared";
import { Logger } from "@nestjs/common";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DbContextService } from "../../src/db/db-context.service.js";
import { PaymentSweeper } from "../../src/payments/payment-sweeper.service.js";
import { checkoutSession, fakeWebhookSecret, nowSeconds, signature, signHeader, stripeEvent, stripeId } from "../support/fake-stripe.js";
import { type Inv, paymentsHarness, TOTAL, type Who } from "../support/payments-qa.js";
import { cleanup, F } from "./support.js";

const h = paymentsHarness();
const { owner, provider } = h;
let app: Awaited<ReturnType<typeof h.start>>;

beforeAll(async () => {
  app = await h.start();
});
beforeEach(() => {
  provider.reset();
  h.messages.jobs = [];
});
afterEach(() => h.checkLedger());
afterAll(async () => {
  await h.stop();
  await cleanup(owner);
  await owner.$disconnect();
});

const report = async (who: Who, query: Record<string, unknown> = {}) => {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  return ReconciliationReport.parse((await h.get(who, "/reconciliation").query({ from: day(-2), to: day(1), pageSize: 100, ...query }).expect(200)).body);
};
const row = async (inv: Inv) => {
  for (let page = 1; page < 20; page++) {
    const r = await report("admin", { page });
    const hit = r.items.find((i) => i.invoiceId === inv.id);
    if (hit) return hit;
    if (page * 100 >= r.total) break;
  }
  throw new Error("invoice not in the reconciliation report");
};
const kinds = async (inv: Inv) => [...new Set((await row(inv)).mismatches.map((m) => m.kind))].sort();
const codes = (answers: Array<{ status: number; body: { code?: string } }>) => answers.map((a) => [a.status, a.body.code ?? "ok"] as const);

describe("duplicate and out-of-order webhooks (cases 1-3, 9, 10)", () => {
  it("ten copies at once, then a re-signed retry, then a second event id for the same session: one credit, no false DUPLICATE flag", async () => {
    const l = await h.linked();
    const event = h.paidEvent(l);
    const answers = await Promise.all(Array.from({ length: 10 }, () => h.deliver(event)));
    expect(answers.map((a) => a.status)).toEqual(Array(10).fill(200));
    await h.deliver(event).expect(200);
    await h.deliver(h.paidEvent(l, {}, "checkout.session.async_payment_succeeded")).expect(200);
    expect(await h.state(l.inv)).toEqual({ invoice: "PAID", paid: l.inv.total, job: "PAID" });
    expect(await h.eventRows(event.id)).toBe(1);
    expect(await h.flags(l.paymentId)).toEqual([]);
    expect(h.messages.jobs.filter((j) => j.paymentId === l.paymentId)).toHaveLength(1);
  });

  it("intent and charge events before and after the checkout event never credit by themselves", async () => {
    const l = await h.linked();
    const intent = (type: string) => stripeEvent(type, { id: l.intent, object: "payment_intent", amount: l.inv.total, amount_received: l.inv.total, currency: "php" });
    await h.deliver(intent("payment_intent.payment_failed")).expect(200);
    await h.deliver(intent("payment_intent.succeeded")).expect(200);
    expect((await h.state(l.inv)).invoice).toBe("SENT");
    await h.deliver(h.paidEvent(l, { payment_status: "unpaid" })).expect(200); // completed, money still pending
    expect((await h.stored(l.paymentId)).status).toBe("PENDING");
    await h.deliver(h.paidEvent(l)).expect(200);
    await h.deliver(intent("payment_intent.succeeded")).expect(200);
    await h.deliver(stripeEvent("charge.refunded", { id: stripeId("ch"), object: "charge", amount: l.inv.total, amount_refunded: l.inv.total, currency: "php", payment_intent: l.intent })).expect(200);
    expect(await h.state(l.inv)).toEqual({ invoice: "PAID", paid: l.inv.total, job: "PAID" });
    expect(await h.refundsOf(l.paymentId)).toEqual([]);
  });

  it.each(["expired", "cancelled"] as const)("money arriving after the link was %s is never credited: ORPHAN_PAYMENT", async (how) => {
    const l = await h.linked();
    if (how === "expired") await h.deliver(h.expiredEvent(l)).expect(200);
    else await h.post("mgrA", `/payments/${l.paymentId}/cancel-link`).expect(200);
    await h.deliver(h.paidEvent(l)).expect(200);
    expect(await h.stored(l.paymentId)).toMatchObject({ status: "FAILED", failureCode: how });
    expect(await h.state(l.inv)).toEqual({ invoice: "SENT", paid: 0, job: "DONE" });
    expect(await h.flags(l.paymentId)).toEqual(["ORPHAN_PAYMENT"]);
    expect(await kinds(l.inv)).toEqual(["ORPHAN_PAYMENT"]);
  });

  it("refund succeeded before created (pending): settled once, the late event is a no-op", async () => {
    const l = await h.paidByCard();
    const made = await h.refund("admin", l.paymentId, 100_000).expect(201);
    const re = provider.refunds.get(made.body.id)!.id;
    await h.deliver(h.refundEvent(l, re, 100_000)).expect(200);
    await h.deliver(h.refundEvent(l, re, 100_000, "pending", {}, "refund.created")).expect(200);
    expect((await h.refundsOf(l.paymentId)).map((r) => r.status)).toEqual(["SUCCEEDED"]);
    expect(await h.state(l.inv)).toEqual({ invoice: "PART_PAID", paid: l.inv.total - 100_000, job: "PAID" });
    expect(await h.flags(l.paymentId)).toEqual([]);
  });

  it("a failed card refund leaves the money with us; a later contradicting success is flagged, not applied", async () => {
    const l = await h.paidByCard();
    const made = await h.refund("admin", l.paymentId, 100_000).expect(201);
    const re = provider.refunds.get(made.body.id)!.id;
    await h.deliver(h.refundEvent(l, re, 100_000, "failed", {}, "refund.failed")).expect(200);
    expect(await h.state(l.inv)).toMatchObject({ invoice: "PAID", paid: l.inv.total });
    await h.deliver(h.refundEvent(l, re, 100_000)).expect(200);
    expect((await h.refundsOf(l.paymentId)).map((r) => r.status)).toEqual(["FAILED"]);
    expect(await h.flags(l.paymentId)).toEqual(["REFUND_UNMATCHED"]);
    await h.refund("admin", l.paymentId, l.inv.total).expect(201); // the failed one no longer counts against the balance
  });

  it("a refund made in the Stripe dashboard is recorded once; one bigger than what is left is only flagged", async () => {
    const l = await h.paidByCard();
    const re = stripeId("re");
    const event = h.refundEvent(l, re, 200_000);
    await Promise.all([h.deliver(event).expect(200), h.deliver(event).expect(200), h.deliver(h.refundEvent(l, re, 200_000)).expect(200)]);
    expect(await h.refundsOf(l.paymentId)).toMatchObject([{ providerRef: re, status: "SUCCEEDED", amountMinor: 200_000, createdById: null }]);
    await h.deliver(h.refundEvent(l, stripeId("re"), l.inv.total - 200_000 + 1)).expect(200);
    expect(await h.refundsOf(l.paymentId)).toHaveLength(1);
    expect(await h.flags(l.paymentId)).toEqual(["REFUND_UNMATCHED"]);
  });

  it("an event for a session we never made writes only the event row", async () => {
    const before = await Promise.all([owner.payment.count({ where: { companyId: F.company } }), owner.paymentAnomaly.count()]);
    const event = stripeEvent("checkout.session.completed", checkoutSession(stripeId("cs_test"), TOTAL, stripeId("pi")));
    await h.deliver(event).expect(200);
    expect(await h.eventRows(event.id)).toBe(1);
    expect(await Promise.all([owner.payment.count({ where: { companyId: F.company } }), owner.paymentAnomaly.count()])).toEqual(before);
  });
});

describe("refused deliveries and requests (cases 4-6, 9, 13, 14, 23, 24)", () => {
  it("anything not signed by us just now is 400 and writes nothing; a signed live event is 200 and writes nothing", async () => {
    const l = await h.linked();
    const event = h.paidEvent(l);
    const body = JSON.stringify(event);
    const now = nowSeconds();
    const send = (sent: string, header?: string) => {
      const r = h.http().post("/webhooks/stripe").set("Content-Type", "application/json");
      return (header === undefined ? r : r.set("Stripe-Signature", header)).send(sent);
    };
    const tries: Array<[string, string, string?]> = [
      ["one byte changed", body.replace('"mode":"payment"', '"mode":"paymenT"'), signHeader(body, h.secret)],
      ["wrong secret", body, signHeader(body, fakeWebhookSecret())],
      ["no header", body],
      ["v0 only", body, `t=${now},v0=${signature(body, h.secret, now)}`],
      ["301 s old", body, signHeader(body, h.secret, now - 301)],
      ["ahead of our clock", body, signHeader(body, h.secret, now + 320)],
    ];
    for (const [name, sent, header] of tries) {
      const r = await send(sent, header);
      expect([r.status, r.body.code], name).toEqual([400, "webhook_signature_invalid"]);
    }
    await h.deliver({ ...event, livemode: true }).expect(200);
    expect(await h.eventRows(event.id)).toBe(0);
    expect((await h.stored(l.paymentId)).status).toBe("PENDING");
    await h.deliver(event).expect(200);
    await h.deliver(h.expiredEvent(l)).expect(200); // expired after completed: stale
    expect(await h.state(l.inv)).toEqual({ invoice: "PAID", paid: l.inv.total, job: "PAID" });
    expect((await h.stored(l.paymentId)).status).toBe("SUCCEEDED");
    expect(await h.flags(l.paymentId)).toEqual([]);
  });

  it("pay link and manual payment refuse a client amount, a missing key, a future date and an invoice that is not payable", async () => {
    const inv = await h.invoice();
    const url = `/invoices/${inv.id}/payment-link`;
    await h.post("mgrA", url, { amountMinor: 1 }, randomUUID()).expect(400);
    expect((await h.post("mgrA", url).expect(428)).body.code).toBe("idempotency_key_required");
    expect((await h.post("admin", `/invoices/${inv.id}/payments`, { method: "CASH", amountMinor: 1, receivedAt: h.receivedAt() }).expect(428)).body.code).toBe("idempotency_key_required");
    expect((await h.cash("admin", inv.id, 1_000, randomUUID(), { receivedAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(422)).body.code).toBe("received_at_in_future");
    await h.cash("admin", inv.id, 1_000, randomUUID(), { method: "CARD" }).expect(400);
    await h.post("admin", `/invoices/${inv.id}/void`, { reason: "Raised by mistake" }).expect(200);
    for (const answer of [await h.link("mgrA", inv.id), await h.cash("admin", inv.id, 1_000)]) expect([answer.status, answer.body.code]).toEqual([409, "invoice_not_payable"]);
    expect(await owner.payment.count({ where: { invoiceId: inv.id } })).toBe(0);
    expect(provider.sessionsCreated).toHaveLength(0);
  });

  it("a second payment claiming the same PaymentIntent is answered 200, flagged DUPLICATE and not credited", async () => {
    const [one, two] = [await h.paidByCard(), await h.linked()];
    await h.deliver(h.paidEvent({ ...two, intent: one.intent })).expect(200);
    expect(await h.state(two.inv)).toEqual({ invoice: "SENT", paid: 0, job: "DONE" });
    expect(await h.flags(two.paymentId)).toEqual(["DUPLICATE"]);
  });

  it("a refund Stripe refuses is kept as FAILED and frees the balance", async () => {
    const l = await h.paidByCard();
    provider.next = "refuse";
    expect((await h.refund("admin", l.paymentId, l.inv.total).expect(503)).body.code).toBe("payments_unavailable");
    expect((await h.refundsOf(l.paymentId)).map((r) => r.status)).toEqual(["FAILED"]);
    await h.refund("admin", l.paymentId, l.inv.total).expect(201);
  });
});

describe("amount and currency mismatches (cases 7, 8)", () => {
  it.each([
    ["one centavo short", (total: number) => ({ amount_total: total - 1 }), "amount_mismatch", "AMOUNT_MISMATCH"],
    ["one centavo over", (total: number) => ({ amount_total: total + 1 }), "amount_mismatch", "AMOUNT_MISMATCH"],
    ["zero", () => ({ amount_total: 0 }), "amount_mismatch", "AMOUNT_MISMATCH"],
    ["US dollars", () => ({ currency: "usd" }), "currency_mismatch", "CURRENCY_MISMATCH"],
  ] as const)("%s: FAILED, flagged, a corrected replay is not credited either, and a new link can be made", async (_name, over, failureCode, kind) => {
    const l = await h.linked();
    await h.deliver(h.paidEvent(l, over(l.inv.total))).expect(200);
    await h.deliver(h.paidEvent(l)).expect(200); // same intent, right amount: the payment was already rejected
    expect(await h.stored(l.paymentId)).toMatchObject({ status: "FAILED", failureCode });
    expect(await h.state(l.inv)).toEqual({ invoice: "SENT", paid: 0, job: "DONE" });
    expect(await h.flags(l.paymentId)).toEqual([kind]);
    expect(await kinds(l.inv)).toEqual([kind]);
    expect(h.messages.jobs).toEqual([]);
    expect((await h.link("mgrA", l.inv.id).expect(201)).body.paymentId).not.toBe(l.paymentId);
  });

  it("metadata naming another invoice, company and amount changes nothing: only the session id is looked up", async () => {
    const [mine, victim] = [await h.linked(), await h.linked(F.cityB)];
    await h.deliver(h.paidEvent(mine, { metadata: { dispatchly_payment_id: victim.paymentId, invoiceId: victim.inv.id, companyId: F.otherCompany, amountMinor: "1" }, client_reference_id: victim.paymentId })).expect(200);
    expect((await h.state(mine.inv)).invoice).toBe("PAID");
    expect((await h.stored(victim.paymentId)).status).toBe("PENDING");
  });

  it("a refund event in another currency, or with another amount, is flagged and not applied", async () => {
    const l = await h.paidByCard();
    const made = await h.refund("admin", l.paymentId, 5_000).expect(201);
    const re = provider.refunds.get(made.body.id)!.id;
    await h.deliver(h.refundEvent(l, re, 5_000, "succeeded", { currency: "usd" })).expect(200);
    await h.deliver(h.refundEvent(l, re, 4_999)).expect(200);
    expect((await h.refundsOf(l.paymentId)).map((r) => r.status)).toEqual(["PENDING"]);
    expect(await h.flags(l.paymentId)).toEqual(["AMOUNT_MISMATCH", "CURRENCY_MISMATCH"]);
  });
});

describe("disputes and chargebacks", () => {
  it("opened blocks refunds; lost takes the money back once, the job stays PAID and reconciliation says why", async () => {
    const l = await h.paidByCard();
    const dp = stripeId("dp");
    await h.deliver(h.dispute(l, dp, l.inv.total, "created", "needs_response")).expect(200);
    expect(await h.refundsOf(l.paymentId)).toMatchObject([{ kind: "CHARGEBACK", status: "PENDING" }]);
    expect((await h.state(l.inv)).paid).toBe(l.inv.total); // money is gone only when lost (D2)
    expect((await h.refund("admin", l.paymentId, 1).expect(409)).body.code).toBe("payment_not_refundable");
    const lost = h.dispute(l, dp, l.inv.total, "closed", "lost");
    await Promise.all([h.deliver(lost).expect(200), h.deliver(lost).expect(200)]);
    await h.deliver(h.dispute(l, dp, l.inv.total, "closed", "lost")).expect(200);
    expect(await h.refundsOf(l.paymentId)).toMatchObject([{ kind: "CHARGEBACK", status: "SUCCEEDED" }]);
    expect((await h.stored(l.paymentId)).status).toBe("REFUNDED");
    expect(await h.state(l.inv)).toEqual({ invoice: "SENT", paid: 0, job: "PAID" });
    expect(await kinds(l.inv)).toEqual(["CHARGEBACK", "MISSING_PAYMENT"]);
  });

  it("won gives the balance back to refunds", async () => {
    const l = await h.paidByCard();
    const dp = stripeId("dp");
    await h.deliver(h.dispute(l, dp, l.inv.total, "created", "needs_response")).expect(200);
    await h.deliver(h.dispute(l, dp, l.inv.total, "closed", "won")).expect(200);
    expect((await h.refundsOf(l.paymentId)).map((r) => r.status)).toEqual(["FAILED"]);
    expect(await h.state(l.inv)).toEqual({ invoice: "PAID", paid: l.inv.total, job: "PAID" });
    expect(await row(l.inv)).toMatchObject({ state: "MATCHED" });
    await h.refund("admin", l.paymentId, l.inv.total).expect(201);
  });

  it("closed LOST arriving before created: recorded once in its final state", async () => {
    const l = await h.paidByCard();
    const dp = stripeId("dp");
    await h.deliver(h.dispute(l, dp, 200_000, "closed", "lost")).expect(200);
    await h.deliver(h.dispute(l, dp, 200_000, "created", "needs_response")).expect(200);
    expect(await h.refundsOf(l.paymentId)).toMatchObject([{ kind: "CHARGEBACK", status: "SUCCEEDED", amountMinor: 200_000 }]);
    expect(await h.state(l.inv)).toEqual({ invoice: "PART_PAID", paid: l.inv.total - 200_000, job: "PAID" });
  });

  /** QA-4B-01: the WON close stores nothing, so the late `created` opens a PENDING chargeback that nothing will ever settle. */
  it.fails("QA-4B-01: closed WON arriving before created leaves no open chargeback and the payment stays refundable", async () => {
    const l = await h.paidByCard();
    const dp = stripeId("dp");
    await h.deliver(h.dispute(l, dp, l.inv.total, "closed", "won")).expect(200);
    await h.deliver(h.dispute(l, dp, l.inv.total, "created", "needs_response")).expect(200);
    expect((await h.refundsOf(l.paymentId)).filter((r) => r.status === "PENDING")).toEqual([]);
    await h.refund("admin", l.paymentId, 1_000).expect(201);
  });

  it("a dispute bigger than what is left (a refund already pending) is flagged, never stored, and balances hold", async () => {
    const l = await h.paidByCard();
    await h.refund("admin", l.paymentId, 100_000).expect(201);
    const dp = stripeId("dp");
    await h.deliver(h.dispute(l, dp, l.inv.total, "created", "needs_response")).expect(200);
    await h.deliver(h.dispute(l, dp, l.inv.total, "closed", "lost")).expect(200);
    expect((await h.refundsOf(l.paymentId)).map((r) => r.kind)).toEqual(["REFUND"]);
    expect(await h.flags(l.paymentId)).toEqual(["CHARGEBACK", "CHARGEBACK"]);
  });
});

describe("refunds up to and over the balance (cases 15, 16)", () => {
  it("card: partial refunds add up exactly to the payment and not one centavo more, pending ones included", async () => {
    const l = await h.paidByCard();
    const settle = async (amount: number) => {
      const made = Refund.parse((await h.refund("admin", l.paymentId, amount).expect(201)).body);
      expect(made.status).toBe("PENDING");
      return () => h.deliver(h.refundEvent(l, provider.refunds.get(made.id)!.id, amount)).expect(200);
    };
    const part = 200_000;
    const rest = l.inv.total - 2 * part;
    const one = await settle(part);
    const two = await settle(part);
    expect((await h.refund("admin", l.paymentId, rest + 1).expect(422)).body.code).toBe("refund_exceeds_payment");
    await one();
    await two();
    expect(await h.state(l.inv)).toEqual({ invoice: "PART_PAID", paid: rest, job: "PAID" });
    expect((await h.refund("admin", l.paymentId, rest + 1).expect(422)).body.code).toBe("refund_exceeds_payment");
    await (await settle(rest))();
    expect((await h.stored(l.paymentId)).status).toBe("REFUNDED");
    expect(await h.state(l.inv)).toEqual({ invoice: "SENT", paid: 0, job: "PAID" });
    expect((await h.refund("admin", l.paymentId, 1).expect(409)).body.code).toBe("payment_not_refundable");
    expect(provider.refundsCreated).toHaveLength(3);
  });

  it("cash: part payments and part refunds keep the invoice equal to payments less refunds at every step", async () => {
    const inv = await h.invoice();
    const first = (await h.cash("admin", inv.id, 100_000).expect(201)).body.id as string;
    await h.checkLedger();
    expect(await h.state(inv)).toEqual({ invoice: "PART_PAID", paid: 100_000, job: "DONE" }); // rule 3
    await h.cash("admin", inv.id, inv.total - 100_000).expect(201);
    expect(await h.state(inv)).toEqual({ invoice: "PAID", paid: inv.total, job: "PAID" });
    await h.refund("admin", first, 40_000).expect(201);
    await h.checkLedger();
    expect((await h.refund("admin", first, 60_001).expect(422)).body.code).toBe("refund_exceeds_payment");
    await h.refund("admin", first, 60_000).expect(201);
    expect(await h.state(inv)).toEqual({ invoice: "PART_PAID", paid: inv.total - 100_000, job: "PAID" });
    expect((await h.cash("admin", inv.id, 100_001).expect(422)).body.code).toBe("payment_exceeds_balance");
    await h.cash("admin", inv.id, 100_000).expect(201);
    expect((await h.state(inv)).invoice).toBe("PAID");
  });

  it("money must be a positive whole number of centavos, on refunds and manual payments", async () => {
    const paid = await h.paidByCard();
    const open = await h.invoice();
    for (const amountMinor of [0, -1, 1.5, "100", 2 ** 31, Number.MAX_SAFE_INTEGER, null]) {
      const body = { amountMinor, reason: "Customer was not happy" };
      expect((await h.post("admin", `/payments/${paid.paymentId}/refunds`, body, randomUUID())).status, `refund ${String(amountMinor)}`).toBe(400);
      expect((await h.post("admin", `/invoices/${open.id}/payments`, { method: "CASH", amountMinor, receivedAt: h.receivedAt() }, randomUUID())).status, `cash ${String(amountMinor)}`).toBe(400);
    }
    await h.post("admin", `/payments/${paid.paymentId}/refunds`, { amountMinor: 100 }, randomUUID()).expect(400); // no reason
    await h.post("admin", `/payments/not-a-uuid/refunds`, { amountMinor: 100, reason: "Customer was not happy" }, randomUUID()).expect((r) => expect([400, 404]).toContain(r.status));
    expect(await h.refundsOf(paid.paymentId)).toEqual([]);
  });

  /** QA-4B-02: the duplicate check compares amounts of every received card payment and ignores what was refunded. */
  it.fails("QA-4B-02: paid by card, fully refunded, paid by card again: reconciliation is MATCHED, not DUPLICATE", async () => {
    const first = await h.paidByCard();
    const made = await h.refund("admin", first.paymentId, first.inv.total).expect(201);
    await h.deliver(h.refundEvent(first, provider.refunds.get(made.body.id)!.id, first.inv.total)).expect(200);
    const again = await h.link("admin", first.inv.id).expect(201);
    const second = { ...first, paymentId: again.body.paymentId as string, session: (await h.stored(again.body.paymentId)).providerRef!, intent: stripeId("pi") };
    await h.deliver(h.paidEvent(second)).expect(200);
    expect(await h.state(first.inv)).toEqual({ invoice: "PAID", paid: first.inv.total, job: "PAID" });
    expect(await row(first.inv)).toMatchObject({ state: "MATCHED", mismatches: [] });
  });
});

describe("two people at once", () => {
  const no500 = (answers: Array<{ status: number }>) => expect(answers.filter((a) => a.status >= 500 && a.status !== 503)).toEqual([]);

  it("admin and city manager ask for the pay link together: one open payment, both get it or are told to retry", async () => {
    for (let i = 0; i < 5; i++) {
      const inv = await h.invoice();
      const got = await Promise.all([h.link("admin", inv.id), h.link("mgrA", inv.id)]);
      no500(got);
      expect(await owner.payment.count({ where: { invoiceId: inv.id, status: "PENDING" } })).toBe(1);
      const links = got.filter((a) => a.status < 300).map((a) => PaymentLink.parse(a.body).paymentId);
      expect(links.length).toBeGreaterThan(0);
      expect(new Set(links).size).toBe(1);
    }
  });

  it("two admins record the whole amount in cash together: one payment", async () => {
    for (let i = 0; i < 5; i++) {
      const inv = await h.invoice();
      const got = await Promise.all([h.cash("admin", inv.id, inv.total), h.cash("admin2", inv.id, inv.total)]);
      expect(got.map((a) => a.status).filter((s) => s === 201)).toHaveLength(1);
      expect(got.map((a) => a.status).filter((s) => s === 409 || s === 422)).toHaveLength(1);
      expect(await h.state(inv)).toEqual({ invoice: "PAID", paid: inv.total, job: "PAID" });
    }
  });

  it("two admins refund the whole card payment together: one refund at the provider", async () => {
    for (let i = 0; i < 5; i++) {
      const l = await h.paidByCard();
      provider.refundsCreated = [];
      const got = await Promise.all([h.refund("admin", l.paymentId, l.inv.total), h.refund("admin2", l.paymentId, l.inv.total)]);
      expect(codes(got).map((c) => c[0]).filter((s) => s === 201)).toHaveLength(1);
      no500(got);
      expect(provider.refundsCreated).toHaveLength(1);
      expect(await h.refundsOf(l.paymentId)).toHaveLength(1);
    }
  });

  it("a cash payment and a pay link asked for together: never both", async () => {
    for (let i = 0; i < 6; i++) {
      const inv = await h.invoice();
      const got = await Promise.all([h.link("mgrA", inv.id), h.cash("admin", inv.id, inv.total)]);
      no500(got);
      expect(got.filter((a) => a.status < 300), JSON.stringify(codes(got))).toHaveLength(1);
      expect(await owner.payment.count({ where: { invoiceId: inv.id } })).toBe(1);
    }
  });

  it("refunds on two cash payments of one invoice together: both counted", async () => {
    for (let i = 0; i < 5; i++) {
      const inv = await h.invoice();
      const a = (await h.cash("admin", inv.id, 100_000).expect(201)).body.id as string;
      const b = (await h.cash("admin", inv.id, inv.total - 100_000).expect(201)).body.id as string;
      const got = await Promise.all([h.refund("admin", a, 10_000), h.refund("admin2", b, 20_000)]);
      expect(got.map((r) => r.status)).toEqual([201, 201]);
      expect((await h.state(inv)).paid).toBe(inv.total - 30_000);
    }
  });

  it("the paid webhook racing a cancel or a second link request never double credits or answers 500", async () => {
    for (let i = 0; i < 6; i++) {
      const l = await h.linked();
      const event = h.paidEvent(l);
      const other = i % 2 === 0 ? h.post("mgrA", `/payments/${l.paymentId}/cancel-link`) : h.link("admin2", l.inv.id);
      const [hook, second] = await Promise.all([h.deliver(event), other]);
      no500([hook, second]);
      if (hook.status === 503) await h.deliver(event).expect(200); // Stripe's redelivery after a lock conflict
      const payment = await h.stored(l.paymentId);
      if (payment.status === "SUCCEEDED") expect((await h.state(l.inv)).paid).toBe(l.inv.total);
      else expect(await h.flags(l.paymentId)).toEqual(["ORPHAN_PAYMENT"]); // only if the cancel won: flagged, not credited
    }
  });
});

describe("pay link reuse, cancel and expiry (cases 13, 14)", () => {
  const setExpiry = (paymentId: string, seconds: number) =>
    h.rewrite((o) => o.$executeRaw`UPDATE "payments" SET "providerExpiresAt" = now() + make_interval(secs => ${seconds}::int) WHERE "id" = ${paymentId}::uuid`);

  it("reused while 10 minutes or more are left, refused when about to expire, replaced once past expiry plus grace", async () => {
    const l = await h.linked();
    await setExpiry(l.paymentId, 11 * 60);
    expect((await h.link("mgrA", l.inv.id).expect(200)).body).toMatchObject({ paymentId: l.paymentId, reused: true });
    for (const seconds of [9 * 60, -60, -4 * 60]) {
      await setExpiry(l.paymentId, seconds);
      expect((await h.link("mgrA", l.inv.id).expect(409)).body.code, `${seconds}s`).toBe("invoice_has_pending_payment");
    }
    await setExpiry(l.paymentId, -6 * 60);
    const next = await h.link("mgrA", l.inv.id).expect(201);
    expect(next.body.paymentId).not.toBe(l.paymentId);
    expect(await h.stored(l.paymentId)).toMatchObject({ status: "FAILED", failureCode: "expired" });
    await h.deliver(h.paidEvent(l)).expect(200); // the old page was paid after all
    expect((await h.state(l.inv)).paid).toBe(0);
    expect(await h.flags(l.paymentId)).toEqual(["ORPHAN_PAYMENT"]);
  });

  it("a link for a part-paid invoice charges only what is due", async () => {
    const inv = await h.invoice();
    await h.cash("admin", inv.id, 123_457).expect(201);
    const got = await h.link("mgrA", inv.id).expect(201);
    expect(got.body.amountMinor).toBe(inv.total - 123_457);
    expect(provider.sessionsCreated.at(-1)!.amountMinor).toBe(inv.total - 123_457);
    const l = { inv, paymentId: got.body.paymentId as string, session: (await h.stored(got.body.paymentId)).providerRef!, intent: stripeId("pi") };
    await h.deliver(h.paidEvent(l, { amount_total: inv.total - 123_457 })).expect(200);
    expect(await h.state(inv)).toEqual({ invoice: "PAID", paid: inv.total, job: "PAID" });
  });

  it("after a cancel the same key answers the cancelled payment, a new key a new link; audit rows carry no provider data", async () => {
    const inv = await h.invoice();
    const key = randomUUID();
    const first = await h.link("mgrA", inv.id, key).expect(201);
    await h.link("admin", inv.id).expect(200);
    await h.post("mgrA", `/payments/${first.body.paymentId}/cancel-link`).expect(200);
    expect((await h.link("mgrA", inv.id, key).expect(201)).body).toMatchObject({ paymentId: first.body.paymentId, status: "FAILED" });
    expect((await h.link("mgrA", inv.id).expect(201)).body.paymentId).not.toBe(first.body.paymentId);
    const audit = await owner.auditLog.findMany({ where: { companyId: F.company, entityId: first.body.paymentId }, orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => (a.after as { event?: string }).event)).toEqual(["payment_link.created", "payment_link.reused", "payment_link.cancelled", "payment_link.reused"]);
    expect(JSON.stringify(audit.map((a) => [a.before, a.after]))).not.toMatch(/cs_|pi_|checkout\.stripe\.com|@/);
  });

  it("the key of one money action never works for another (case 17)", async () => {
    const [one, two] = [await h.invoice(), await h.invoice()];
    const key = randomUUID();
    const first = await h.link("admin", one.id, key).expect(201);
    expect((await h.cash("admin", two.id, 1_000, key).expect(422)).body.code).toBe("idempotency_key_reused");
    expect((await h.cash("admin", one.id, 1_000, key)).body.code).toMatch(/idempotency_key_reused|invoice_has_pending_payment/);
    const cashKey = randomUUID();
    await h.cash("admin", two.id, 1_000, cashKey).expect(201);
    expect((await h.link("admin", two.id, cashKey).expect(422)).body.code).toBe("idempotency_key_reused");
    // another user sending the same key on the same invoice only gets the open link, never an error that hides or doubles it
    expect((await h.link("mgrA", one.id, key).expect(200)).body).toMatchObject({ paymentId: first.body.paymentId, reused: true });
    const manager = await h.link("mgrB", one.id, key);
    expect(manager.status).toBe(404);
    expect(JSON.stringify(manager.body)).not.toContain(first.body.url);
  });
});

describe("roles, cities and companies", () => {
  let open: Awaited<ReturnType<typeof h.linked>>;
  let paid: Awaited<ReturnType<typeof h.linked>>;
  let flagId: string;
  beforeAll(async () => {
    open = await h.linked();
    paid = await h.paidByCard();
    const bad = await h.linked();
    await h.deliver(h.paidEvent(bad, { amount_total: 1 })).expect(200);
    flagId = (await owner.paymentAnomaly.findFirstOrThrow({ where: { paymentId: bad.paymentId } })).id;
  });

  it.each([
    ["staff1", 403, 403, 403, 403, 403],
    ["sub", 403, 403, 403, 403, 403],
    ["mgrB", 404, 404, 403, 403, 403],
    ["outsider", 404, 404, 404, 404, 404],
  ] as const)("%s: link %i, cancel %i, cash %i, refund %i, resolve %i; nothing changes", async (who, linkS, cancelS, cashS, refundS, resolveS) => {
    const snapshot = async () => JSON.stringify([await h.stored(open.paymentId), await h.refundsOf(paid.paymentId), await h.state(open.inv), await owner.paymentAnomaly.findUnique({ where: { id: flagId } })]);
    const before = await snapshot();
    expect((await h.link(who, open.inv.id)).status).toBe(linkS);
    expect((await h.post(who, `/payments/${open.paymentId}/cancel-link`)).status).toBe(cancelS);
    expect((await h.cash(who, open.inv.id, 1_000)).status).toBe(cashS);
    expect((await h.refund(who, paid.paymentId, 1_000)).status).toBe(refundS);
    expect((await h.post(who, `/reconciliation/anomalies/${flagId}/resolve`, { note: "Checked it" })).status).toBe(resolveS);
    expect(await snapshot()).toBe(before);
    expect(provider.refundsCreated).toHaveLength(0);
  });

  it("without a token every payment route is 401", async () => {
    const urls = ["/payments", "/reconciliation?from=2027-01-01&to=2027-01-02", "/reconciliation/anomalies"];
    for (const url of urls) await h.http().get(url).expect(401);
    for (const url of [`/invoices/${open.inv.id}/payment-link`, `/invoices/${open.inv.id}/payments`, `/payments/${paid.paymentId}/refunds`, `/payments/${paid.paymentId}/cancel-link`, `/reconciliation/anomalies/${flagId}/resolve`])
      await h.http().post(url).send({}).expect(401);
  });

  it("a city manager sees nothing of another city by any filter; another company sees nothing at all", async () => {
    const inB = await h.paidByCard(F.cityB);
    const bad = await h.linked(F.cityB);
    await h.deliver(h.paidEvent(bad, { amount_total: 1 })).expect(200);
    const listed = async (who: Who, query: object) => paged(PaymentListItem.strict()).parse((await h.get(who, "/payments").query({ pageSize: 100, ...query }).expect(200)).body);
    for (const query of [{ invoiceId: inB.inv.id }, { cityId: F.cityB }]) expect((await listed("mgrA", query)).total).toBe(0);
    for (const query of [{ invoiceId: bad.inv.id }, { cityId: F.cityB }]) expect((await h.get("mgrA", "/reconciliation/anomalies").query(query).expect(200)).body).toEqual({ items: [], total: 0 });
    expect((await report("mgrA", { cityId: F.cityB })).total).toBe(0);
    expect(new Set((await report("mgrA")).items.map((r) => r.cityId))).toEqual(new Set([F.cityA]));
    expect(new Set((await report("mgrB")).items.map((r) => r.cityId))).toEqual(new Set([F.cityB]));
    expect(new Set((await listed("mgrB", {})).items.map((r) => r.cityId))).toEqual(new Set([F.cityB]));

    expect((await listed("outsider", {})).total).toBe(0);
    expect((await listed("outsider", { invoiceId: paid.inv.id, cityId: F.cityA })).total).toBe(0);
    expect((await report("outsider")).total).toBe(0);
    expect((await h.get("outsider", "/reconciliation/anomalies").expect(200)).body).toEqual({ items: [], total: 0 });
    for (const who of ["staff1", "sub"] as const) for (const url of ["/payments", "/reconciliation?from=2027-01-01&to=2027-01-02", "/reconciliation/anomalies"]) await h.get(who, url).expect(403);
  });

  it("no list or report hands out a provider id or a pay page address", async () => {
    const bodies = [
      (await h.get("admin", "/payments").query({ pageSize: 100 }).expect(200)).body,
      await report("admin"),
      (await h.get("admin", "/reconciliation/anomalies").query({ pageSize: 100 }).expect(200)).body,
    ];
    expect(JSON.stringify(bodies)).not.toMatch(/"(cs|pi|re|dp|evt)_|checkout\.stripe\.com/);
    PaymentAnomaly.strict().parse(bodies[2]!.items[0]);
    Payment.parse(bodies[0]!.items[0]);
  });
});

describe("date filters at the edge", () => {
  /** QA-4B-03: the day after 9999-12-31 is year 10000, which the query engine cannot take. */
  it.fails("QA-4B-03: the last day the schema accepts answers 200 or 400, never 500", async () => {
    expect((await h.get("admin", "/payments?to=9999-12-31")).status).toBeLessThan(500);
    expect((await h.get("admin", "/reconciliation?from=9999-12-01&to=9999-12-31")).status).toBeLessThan(500);
  });
});

describe("database facts, lookups and the sweeper (cases 19, 20)", () => {
  it("the app role cannot write webhook_events itself", async () => {
    const eventId = stripeId("evt");
    const err = await app
      .get(DbContextService)
      .runWithoutContext((tx) => tx.$executeRaw`INSERT INTO "webhook_events" ("provider", "eventId", "type") VALUES ('stripe', ${eventId}, 'checkout.session.completed')`)
      .catch((e: unknown) => e);
    expect(String((err as Error).message)).toMatch(/permission denied/);
    expect(await h.eventRows(eventId)).toBe(0);
  });

  it("a refund event naming another payment's refund does not settle it", async () => {
    const [mine, other] = [await h.paidByCard(), await h.paidByCard()];
    provider.next = "timeout";
    const pending = (await h.refund("admin", mine.paymentId, 7_000).expect(202)).body.id as string;
    await h.deliver(h.refundEvent(other, stripeId("re"), 7_000, "succeeded", { metadata: { dispatchly_refund_id: pending } })).expect(200);
    expect((await h.refundsOf(mine.paymentId)).map((r) => r.status)).toEqual(["PENDING"]);
    expect((await h.refundsOf(other.paymentId)).map((r) => [r.id === pending, r.status])).toEqual([[false, "SUCCEEDED"]]); // the dashboard refund it really is
  });

  it("a cash payment whose reference looks like a session id is never matched by a checkout event", async () => {
    const inv = await h.invoice();
    const reference = stripeId("cs_test").slice(0, 90);
    await h.cash("admin", inv.id, 1_000, randomUUID(), { reference }).expect(201);
    const event = stripeEvent("checkout.session.completed", checkoutSession(reference, 1_000, stripeId("pi")));
    await h.deliver(event).expect(200);
    expect(await owner.webhookEvent.findFirstOrThrow({ where: { eventId: event.id } })).toMatchObject({ lockedPaymentId: null });
  });

  it("a full sweep never runs as SYSTEM and settles a lost webhook once", async () => {
    const l = await h.linked();
    await h.rewrite((o) => o.$executeRaw`UPDATE "payments" SET "createdAt" = now() - interval '25 hours', "providerExpiresAt" = now() - interval '1 hour' WHERE "id" = ${l.paymentId}::uuid`);
    const db = app.get(DbContextService);
    const real = db.runAsSystem.bind(db);
    let asSystem = 0;
    db.runAsSystem = ((...args: Parameters<typeof real>) => (asSystem++, real(...args))) as typeof db.runAsSystem;
    const event = h.paidEvent(l);
    provider.sessionState = "complete";
    provider.events = [event];
    try {
      await Promise.all([app.get(PaymentSweeper).run(), h.deliver(event).expect(200)]);
      await app.get(PaymentSweeper).run();
    } finally {
      db.runAsSystem = real;
    }
    expect(asSystem).toBe(0);
    expect(await h.state(l.inv)).toEqual({ invoice: "PAID", paid: l.inv.total, job: "PAID" });
    expect(await h.eventRows(event.id)).toBe(1);
  });
});

describe("logs (case 12)", () => {
  it("refunds, disputes and refused deliveries log no body, signature, email, pay page or secret", async () => {
    const lines: string[] = [];
    const take = (...a: unknown[]) => void lines.push(JSON.stringify(a));
    Logger.overrideLogger({ log: take, error: take, warn: take, debug: take, verbose: take, fatal: take });
    try {
      const l = await h.paidByCard();
      const url = (await h.stored(l.paymentId)).providerUrl!;
      provider.next = "refuse";
      await h.refund("admin", l.paymentId, 1_000).expect(503);
      await h.deliver(h.dispute(l, stripeId("dp"), 1_000, "created", "needs_response")).expect(200);
      await h.deliver(JSON.stringify({ ...h.paidEvent(l), livemode: true })).expect(200);
      await h.deliver(stripeEvent("refund.updated", { id: stripeId("re"), object: "refund", note: "payer@example.test" })).expect(400);
      const all = lines.join("\n");
      expect(all).toContain("stripe_livemode_event");
      for (const s of ["payer@example.test", "A Payer", url, "v1=", h.secret, h.env.STRIPE_SECRET_KEY, "Customer was not happy"]) expect(all).not.toContain(s);
    } finally {
      Logger.overrideLogger(false);
    }
  });
});

describe("reconciliation totals against the raw rows", () => {
  it("summary, rows, filters and paging agree with sums taken straight from the tables", async () => {
    const [invoices, payments] = await Promise.all([
      owner.invoice.findMany({ where: { companyId: F.company, status: { not: "DRAFT" }, deletedAt: null } }),
      owner.payment.findMany({ where: { companyId: F.company, status: { in: ["SUCCEEDED", "REFUNDED"] } } }),
    ]);
    const expected = (cityId?: string) => {
      const own = invoices.filter((i) => !cityId || i.cityId === cityId);
      const ids = new Set(own.map((i) => i.id));
      const money = payments.filter((p) => p.invoiceId && ids.has(p.invoiceId));
      const total = (ns: number[]) => ns.reduce((s, n) => s + n, 0);
      return {
        invoiceCount: own.length,
        invoicedMinor: total(own.filter((i) => i.status !== "VOID").map((i) => i.totalMinor)),
        receivedMinor: total(money.map((p) => p.amountMinor)),
        refundedMinor: total(money.map((p) => p.refundedMinor)),
        outstandingMinor: total(own.filter((i) => i.status !== "VOID").map((i) => i.totalMinor - i.paidMinor)),
        creditMinor: 0,
      };
    };
    expect(invoices.length).toBeGreaterThan(50); // everything the tests above made
    for (const [who, city] of [["admin", undefined], ["mgrA", F.cityA], ["mgrB", F.cityB]] as const) {
      const first = await report(who, { pageSize: 25 });
      expect(first.summary).toMatchObject(expected(city));
      expect(first.summary.matched + first.summary.open + first.summary.mismatched).toBe(first.summary.invoiceCount);
      const seen: string[] = [];
      for (let page = 1; (page - 1) * 25 < first.total; page++) {
        for (const r of (await report(who, { pageSize: 25, page })).items) {
          seen.push(r.invoiceId);
          expect(r.paidMinor).toBe(r.computedPaidMinor);
          expect(r.computedPaidMinor).toBe(r.receivedMinor - r.refundedMinor);
        }
      }
      expect(seen.sort()).toEqual(invoices.filter((i) => !city || i.cityId === city).map((i) => i.id).sort());
      const byState = await Promise.all((["MATCHED", "OPEN", "MISMATCH"] as const).map((state) => report(who, { state })));
      expect(byState.map((r) => r.total)).toEqual([first.summary.matched, first.summary.open, first.summary.mismatched]);
      expect(byState.reduce((s, r) => s + r.summary.receivedMinor, 0)).toBe(first.summary.receivedMinor);
    }
  });
});
