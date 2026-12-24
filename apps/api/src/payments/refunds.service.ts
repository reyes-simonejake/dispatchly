import { Inject, Injectable, Logger } from "@nestjs/common";
import { checkRefundRequest, invoiceStatusAfterPayments, type Refund, type RefundInput } from "@dispatchly/shared";
import type { Refund as RefundRow } from "@prisma/client";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { AuditService } from "../db/audit.service.js";
import type { Tx } from "../db/db-context.service.js";
import { type Caller, CallerTxService } from "./caller-tx.service.js";
import { conflict, DETAIL, paymentNotFound, paymentsUnavailable, unprocessable } from "./payment-problems.js";
import { PAYMENT_PROVIDER, type PaymentProvider, ProviderError } from "./payment-provider.js";
import { idempotencyKeyReused, REFUND_ROUTE, requestHash } from "./request-hash.js";

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Pure. A refund for managers. No provider reference is ever returned. */
export function toRefund(r: RefundRow): Refund {
  return { id: r.id, paymentId: r.paymentId, kind: r.kind, status: r.status, amountMinor: r.amountMinor, reason: r.reason, createdAt: r.createdAt.toISOString(), succeededAt: iso(r.succeededAt) };
}

/** What the refund route answers: 201 when it was accepted (or settled, for cash), 202 while the provider's answer is unknown. */
export interface RefundOutcome {
  status: 201 | 202;
  refund: Refund;
}

/** Pure. The answer for a stored refund: 202 while a card refund is PENDING with no provider reference yet, else 201. */
export function refundStatusCode(r: Pick<RefundRow, "status" | "providerRef">, isCard: boolean): 201 | 202 {
  return isCard && r.status === "PENDING" && r.providerRef === null ? 202 : 201;
}

interface LockedPayment {
  id: string;
  cityId: string;
  invoiceId: string | null;
  status: "PENDING" | "SUCCEEDED" | "FAILED" | "REFUNDED";
  method: "CARD" | "BANK_TRANSFER" | "CASH" | "OTHER";
  amountMinor: number;
  refundedMinor: number;
  providerIntentRef: string | null;
}

interface Prepared {
  refund: RefundRow;
  payment: LockedPayment;
  /** Call the provider (a new card refund, or a replay of one that never got its reference while it is still recallable). */
  callProvider: boolean;
}

/**
 * Refunds (docs/PAYMENTS.md §7; ADMIN only, REFUND_ROLES). The key replay compares the payment AND the request hash (SEC-43; there is no
 * definer function for refunds, so the API does it, filtered by company and caller).
 *   1. Transaction 1 (as the caller): the payment row locked FOR UPDATE, the key lookup, checkRefundRequest (pending refunds and open
 *      disputes count), then a PENDING refund with key, hash and creator, and the audit row `refund.requested`. A cash or bank payment's
 *      refund is settled SUCCEEDED in the same transaction (the money goes back by hand), with the payment and invoice recomputed (a PAID
 *      job stays PAID, D3).
 *   2. A card refund goes to the provider OUTSIDE the transaction (idempotency key `refund:<refundId>`, metadata `dispatchly_refund_id`).
 *   3. The returned `re_` id is stored by compare-and-set (zero rows = the webhook got there first, fine).
 *   4. An explicit refusal marks the refund FAILED with the audit row `refund.refused` (type and code only) and answers 503; an unknown
 *      outcome leaves it PENDING and answers 202. The `refund.*` webhook settles it, or the sweeper resolves it (SEC-50).
 * A replay re-calls the provider only for a PENDING card refund with no reference created under PROVIDER_RECALL_HOURS ago (database clock).
 */
@Injectable()
export class RefundsService {
  private readonly log = new Logger(RefundsService.name);

  constructor(
    private readonly callerTx: CallerTxService,
    private readonly audit: AuditService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(paymentId: string, input: RefundInput, idempotencyKey: string, caller: Caller): Promise<RefundOutcome> {
    const hash = requestHash("POST", REFUND_ROUTE, paymentId, input);
    const prepared = await this.callerTx.run(caller, (tx) => this.prepare(tx, paymentId, input, idempotencyKey, hash, caller));
    const { refund, payment } = prepared;
    const isCard = payment.method === "CARD";
    if (!prepared.callProvider) return { status: refundStatusCode(refund, isCard), refund: toRefund(refund) };

    if (!this.config.PAYMENTS_ENABLED) {
      // A replay of a refund made while payments were on: it stays PENDING. A new one is refused in `prepare`, before any row exists.
      throw paymentsUnavailable("Card refunds are not available right now. Try again later with the same request.");
    }
    try {
      const sent = await this.provider.createRefund({ refundId: refund.id, paymentIntent: payment.providerIntentRef!, amountMinor: refund.amountMinor });
      const stored = await this.callerTx.run(caller, async (tx) => {
        // Compare-and-set: only a PENDING refund with no reference (or this very one) takes it.
        await tx.refund.updateMany({ where: { id: refund.id, status: "PENDING", OR: [{ providerRef: null }, { providerRef: sent.id }] }, data: { providerRef: sent.id } });
        return tx.refund.findFirst({ where: { id: refund.id } });
      });
      this.log.log({ msg: "refund sent to the provider", refundId: refund.id, paymentId, providerRefundId: sent.id });
      return { status: 201, refund: toRefund(stored ?? refund) };
    } catch (err) {
      const pe = err instanceof ProviderError ? err : null;
      if (pe === null) throw err; // a database error after the provider call: the refund is at the provider; the webhook attaches it
      this.log.warn({ msg: "refund not confirmed by the provider", refundId: refund.id, paymentId, ...pe.toLog() });
      if (pe.outcome === "unknown") return { status: 202, refund: toRefund(refund) };
      await this.markRefused(caller, refund, pe);
      throw paymentsUnavailable("The card refund was refused by the payment provider. Nothing was refunded.");
    }
  }

  private async prepare(tx: Tx, paymentId: string, input: RefundInput, key: string, hash: string, caller: Caller): Promise<Prepared> {
    // RLS: an ADMIN sees every city of the company; the lock serialises refunds on one payment (the database guard counts again under it).
    const locked = await tx.$queryRaw<LockedPayment[]>`
      SELECT p."id", p."cityId", p."invoiceId", p."status"::text AS "status", p."method"::text AS "method", p."amountMinor", p."refundedMinor", p."providerIntentRef"
        FROM "payments" p WHERE p."id" = ${paymentId}::uuid FOR UPDATE`;
    const payment = locked[0];
    if (!payment) throw paymentNotFound();

    const hit = await tx.refund.findFirst({ where: { companyId: caller.principal.companyId, createdById: caller.principal.userId, idempotencyKey: key } });
    if (hit) {
      if (hit.paymentId !== paymentId || hit.requestHash !== hash) throw idempotencyKeyReused();
      const young = await tx.$queryRaw<Array<{ young: boolean }>>`SELECT (now() - ${hit.createdAt}::timestamptz) < interval '23 hours' AS "young"`;
      const recallable = payment.method === "CARD" && hit.status === "PENDING" && hit.providerRef === null && young[0]?.young === true;
      return { refund: hit, payment, callProvider: recallable };
    }

    const others = await tx.refund.findMany({ where: { paymentId }, select: { kind: true, status: true, amountMinor: true } });
    const check = checkRefundRequest(input.amountMinor, payment, others);
    if (!check.ok) {
      if (check.code === "payment_not_refundable") throw conflict(check.code, DETAIL.payment_not_refundable);
      throw unprocessable(check.code, DETAIL.refund_exceeds_payment);
    }
    const isCard = payment.method === "CARD";
    if (isCard && payment.providerIntentRef === null) throw conflict("payment_not_refundable", "This card payment has no provider record to refund against. Refund it at the provider and record it there.");

    // SEC-57: never keep a refund we said we could not make; it would be sent later, once the keys are back.
    if (isCard && !this.config.PAYMENTS_ENABLED) throw paymentsUnavailable("Card refunds are not available right now. Nothing was refunded.");

    const refund = await tx.refund.create({
      data: {
        companyId: caller.principal.companyId,
        cityId: payment.cityId,
        paymentId,
        kind: "REFUND",
        status: "PENDING",
        amountMinor: input.amountMinor,
        reason: input.reason,
        createdById: caller.principal.userId,
        idempotencyKey: key,
        requestHash: hash,
      },
    }).catch((err: unknown) => {
      // SEC-59: the same key used at the same moment on another payment (refunds_idempotency_key; a new row has no other unique value).
      if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002") throw idempotencyKeyReused();
      throw err;
    });
    await this.audit.record({
      action: "CREATE",
      entity: "refund",
      entityId: refund.id,
      cityId: payment.cityId,
      after: { event: "refund.requested", paymentId, invoiceId: payment.invoiceId, amountMinor: refund.amountMinor, method: payment.method },
      reason: input.reason,
    });
    if (isCard) return { refund, payment, callProvider: true };
    return { refund: await this.settleManual(tx, refund, payment), payment, callProvider: false };
  }

  /** A cash or bank refund: SUCCEEDED now, the payment's refunded amount and the invoice recomputed in the same transaction. */
  private async settleManual(tx: Tx, refund: RefundRow, payment: LockedPayment): Promise<RefundRow> {
    const settled = await tx.refund.update({ where: { id: refund.id }, data: { status: "SUCCEEDED", succeededAt: new Date() } });
    const refundedMinor = payment.refundedMinor + refund.amountMinor;
    await tx.payment.update({
      where: { id: payment.id },
      data: { refundedMinor, status: refundedMinor >= payment.amountMinor ? "REFUNDED" : "SUCCEEDED" },
    });
    if (payment.invoiceId !== null) await recomputeInvoice(tx, payment.invoiceId);
    return settled;
  }

  private async markRefused(caller: Caller, refund: RefundRow, pe: ProviderError): Promise<void> {
    try {
      await this.callerTx.run(caller, async (tx) => {
        const moved = await tx.refund.updateMany({ where: { id: refund.id, status: "PENDING", providerRef: null }, data: { status: "FAILED" } });
        await this.audit.record({
          action: "UPDATE",
          entity: "refund",
          entityId: refund.id,
          cityId: refund.cityId,
          before: { status: "PENDING" },
          after: { event: "refund.refused", status: moved.count === 1 ? "FAILED" : "PENDING", providerErrorType: pe.providerType, providerErrorCode: pe.providerCode },
        });
      });
    } catch (err) {
      // If the database will not let the app role fail it (a definer-only rule), it stays PENDING: the sweeper fails it after 24 hours.
      this.log.warn({ msg: "could not mark a refused refund FAILED (the sweeper will)", refundId: refund.id, name: err instanceof Error ? err.name : "error" });
    }
  }
}

/**
 * The invoice's paid amount and status from its payments, in the caller's transaction (the same sum the database proves at COMMIT). Never
 * moves a DRAFT or VOID invoice. Returns the new status. A job is moved DONE -> PAID only by the caller, when this returns PAID.
 */
export async function recomputeInvoice(tx: Tx, invoiceId: string): Promise<{ status: string; jobId: string | null; cityId: string } | null> {
  const locked = await tx.$queryRaw<Array<{ id: string; status: string; totalMinor: number; paidMinor: number; jobId: string | null; cityId: string }>>`
    SELECT i."id", i."status"::text AS "status", i."totalMinor", i."paidMinor", i."jobId", i."cityId" FROM "invoices" i WHERE i."id" = ${invoiceId}::uuid FOR UPDATE`;
  const inv = locked[0];
  if (!inv) return null;
  if (inv.status === "DRAFT" || inv.status === "VOID") return { status: inv.status, jobId: inv.jobId, cityId: inv.cityId };
  const payments = await tx.payment.findMany({ where: { invoiceId, status: { in: ["SUCCEEDED", "REFUNDED"] } }, select: { amountMinor: true, refundedMinor: true } });
  const paid = payments.reduce((s, p) => s + p.amountMinor - p.refundedMinor, 0);
  const status = invoiceStatusAfterPayments(inv.status as "SENT" | "PART_PAID" | "PAID", inv.totalMinor, paid);
  if (paid !== inv.paidMinor || status !== inv.status) await tx.invoice.update({ where: { id: invoiceId }, data: { paidMinor: paid, status } });
  return { status, jobId: inv.jobId, cityId: inv.cityId };
}
