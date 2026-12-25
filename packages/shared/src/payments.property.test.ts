/**
 * QA: the permanent form of the security review's ad hoc run (handoffs/2026-12-19-security-to-qa-phase4b.md item 1): random integer inputs
 * with a fixed seed, so a failure always reproduces.
 */
import { describe, expect, it } from "vitest";
import { decidePaymentEvent, type PaymentEventTarget, type PaymentProviderEvent, refundableMinor } from "./payments.js";

/** mulberry32: small, seeded, deterministic. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const rnd = seeded(20261225);
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
/** Small values collide often (equal amounts, exact balances); large ones probe the edges. */
const money = () => pick([0, 1, 2, 3, 100, 101, Math.floor(rnd() * 1_000), 2_147_483_647]);
const at = new Date("2026-12-25T00:00:00.000Z");

function event(): PaymentProviderEvent {
  const base = { occurredAt: at };
  const amountMinor = money();
  const currency = pick(["PHP", "PHP", "USD"]);
  const intentId = pick(["pi_a", "pi_b"]);
  return pick<PaymentProviderEvent>([
    { ...base, kind: "CHECKOUT_PAID", sessionId: "cs_a", intentId, amountMinor, currency },
    { ...base, kind: "CHECKOUT_UNPAID", sessionId: "cs_a" },
    { ...base, kind: "CHECKOUT_FAILED", sessionId: "cs_a", reason: pick(["expired", "async_failed"] as const) },
    { ...base, kind: "INTENT_SUCCEEDED", intentId, amountMinor, currency },
    { ...base, kind: "INTENT_FAILED", intentId },
    { ...base, kind: "CHARGE_REFUNDED", intentId, amountRefundedMinor: amountMinor, currency },
    { ...base, kind: "REFUND", refundRef: "re_a", intentId, amountMinor, currency, status: pick(["PENDING", "SUCCEEDED", "FAILED"] as const), refundHint: null },
    { ...base, kind: "DISPUTE_OPENED", disputeRef: "dp_a", intentId, amountMinor, currency },
    { ...base, kind: "DISPUTE_CLOSED", disputeRef: "dp_a", intentId, amountMinor, currency, outcome: pick(["LOST", "WON"] as const) },
  ]);
}

function target(): PaymentEventTarget {
  const refundState = () => ({ kind: pick(["REFUND", "CHARGEBACK"] as const), status: pick(["PENDING", "SUCCEEDED", "FAILED"] as const), amountMinor: money() });
  return {
    payment:
      rnd() < 0.05
        ? null
        : {
            status: pick(["PENDING", "SUCCEEDED", "FAILED", "REFUNDED"] as const),
            amountMinor: money(),
            refundedMinor: money(),
            currency: pick(["PHP", "PHP", "USD"]),
            providerIntentRef: pick([null, "pi_a", "pi_b"]),
            refunds: Array.from({ length: Math.floor(rnd() * 3) }, refundState),
          },
    refund: rnd() < 0.5 ? null : refundState(),
  };
}

describe("decidePaymentEvent: random inputs (seed 20261225)", () => {
  it("never throws, and moves money only when the event and the stored state both support it", () => {
    const moved = { PAYMENT_SUCCEEDED: 0, REFUND_INSERT: 0, REFUND_SETTLE: 0 };
    for (let i = 0; i < 100_000; i++) {
      const e = event();
      const t = target();
      const d = decidePaymentEvent(e, t);
      const p = t.payment;
      const where = () => `case ${i}: ${JSON.stringify({ e, t, d })}`;
      if (d.action === "PAYMENT_SUCCEEDED") {
        moved.PAYMENT_SUCCEEDED++;
        const ok = e.kind === "CHECKOUT_PAID" && p?.status === "PENDING" && e.amountMinor === p.amountMinor && e.currency === "PHP" && p.currency === "PHP";
        if (!ok) expect.fail(where());
      } else if (d.action === "REFUND_INSERT") {
        moved.REFUND_INSERT++;
        const ok = p?.status === "SUCCEEDED" && t.refund === null && Number.isSafeInteger(d.amountMinor) && d.amountMinor >= 1 && d.amountMinor <= refundableMinor(p, p.refunds);
        if (!ok) expect.fail(where());
      } else if (d.action === "REFUND_SETTLE") {
        moved.REFUND_SETTLE++;
        if (t.refund?.status !== "PENDING") expect.fail(where());
      }
    }
    // the generator really reaches each money-moving branch
    for (const n of Object.values(moved)) expect(n).toBeGreaterThan(100);
  });
});
