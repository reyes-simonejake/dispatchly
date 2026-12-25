import { Inject, Injectable, Logger } from "@nestjs/common";
import { PAYMENT_LINK_TTL_MINUTES, type Payment, type PaymentLink } from "@dispatchly/shared";
import { canAccessCity } from "../auth/principal.js";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { paymentReturnUrls } from "../config/env.js";
import { AuditService } from "../db/audit.service.js";
import type { Tx } from "../db/db-context.service.js";
import { toPayment } from "../invoices/invoice-mapper.js";
import { type Caller, CallerTxService } from "./caller-tx.service.js";
import { AttachResult, CloseResult, type DbPayment, OpenCardResult } from "./payment-db.js";
import { conflict, DETAIL, paymentNotFound, paymentsUnavailable } from "./payment-problems.js";
import { PAYMENT_PROVIDER, type PaymentProvider, ProviderError } from "./payment-provider.js";
import { PAY_LINK_ROUTE, requestHash } from "./request-hash.js";

/** Seconds taken off the 24 h link so our clock running a little ahead of Stripe's never asks for more than Stripe allows. */
export const LINK_CLOCK_MARGIN_SECONDS = 120;
/** SEC-50: a replay calls the provider again only for a link this young (the provider forgets idempotency keys after about 24 h). */
export const PROVIDER_RECALL_HOURS = 23;

/**
 * Pure. When a link expires (unix seconds): the shared TTL after the payment was made, less a small clock margin. From the stored time, not
 * the clock: Stripe refuses a retry whose parameters differ under the same idempotency key (SEC-56).
 */
export function linkExpiresAt(createdAtMs: number): number {
  return Math.floor(createdAtMs / 1000) + PAYMENT_LINK_TTL_MINUTES * 60 - LINK_CLOCK_MARGIN_SECONDS;
}

/** Pure. Does this stored payment still need its Checkout Session (PENDING, no session yet, young enough to call the provider again)? */
export function needsSession(p: Pick<DbPayment, "status" | "providerRef" | "createdAt">, nowMs: number): boolean {
  const created = Date.parse(p.createdAt);
  return p.status === "PENDING" && p.providerRef === null && Number.isFinite(created) && nowMs - created < PROVIDER_RECALL_HOURS * 3_600_000;
}

/** Pure. The response for a stored payment that has its session. */
export function toPaymentLink(p: DbPayment, reused: boolean): PaymentLink | null {
  if (p.invoiceId === null || p.providerUrl === null || p.providerExpiresAt === null) return null;
  return { paymentId: p.id, invoiceId: p.invoiceId, url: p.providerUrl, amountMinor: p.amountMinor, currency: "PHP", status: p.status, expiresAt: p.providerExpiresAt, reused };
}

/**
 * Pay links (docs/PAYMENTS.md §6). The amount is ONLY what app_open_card_payment computed from the locked invoice; the body is `{}`.
 *   1. Transaction 1 (as the caller): app_open_card_payment(invoice, key, hash) -> CREATE | REUSE | REPLAY, plus the audit row
 *      `payment_link.created` / `payment_link.reused`. The function checks role, company and city on the named invoice BEFORE the key.
 *   2. Outside any transaction: the Checkout Session at the provider (idempotency key `checkout:<paymentId>`), only for a PENDING payment
 *      that has no session yet (SEC-50).
 *   3. Transaction 2: app_attach_checkout_session. An explicit refusal closes the payment (`provider_error`, audited) and answers 503; a
 *      timeout leaves it PENDING (a retry with the same key reaches the same session; otherwise the sweeper closes it after 5 minutes).
 * Logs carry our payment id and the session id, never the Checkout URL.
 */
@Injectable()
export class PayLinksService {
  private readonly log = new Logger(PayLinksService.name);

  constructor(
    private readonly callerTx: CallerTxService,
    private readonly audit: AuditService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(invoiceId: string, idempotencyKey: string, caller: Caller): Promise<{ status: 200 | 201; link: PaymentLink }> {
    if (!this.config.PAYMENTS_ENABLED || !this.config.PAYMENT_RETURN_URL) throw paymentsUnavailable();
    const hash = requestHash("POST", PAY_LINK_ROUTE, invoiceId, {});

    const opened = await this.callerTx.run(caller, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ r: unknown }>>`SELECT app_open_card_payment(${invoiceId}::uuid, ${idempotencyKey}, ${hash}) AS r`;
      const result = OpenCardResult.parse(rows[0]?.r);
      const invoice = await tx.invoice.findFirst({ where: { id: invoiceId }, select: { number: true } });
      await this.audit.record({
        action: result.action === "CREATE" ? "CREATE" : "UPDATE",
        entity: "payment",
        entityId: result.payment.id,
        cityId: result.payment.cityId,
        after: {
          event: result.action === "CREATE" ? "payment_link.created" : "payment_link.reused",
          invoiceId,
          amountMinor: result.payment.amountMinor,
          replay: result.action === "REPLAY",
          closedPaymentId: result.closedPaymentId,
        },
      });
      return { ...result, invoiceNumber: invoice?.number ?? "" };
    });

    const { payment } = opened;
    // A replay was made with this very key, so its first answer was a new link (201). A REUSE hands out another key's open link (200).
    const status = opened.action === "REUSE" ? 200 : 201;
    const reused = opened.action === "REUSE";
    if (!needsSession(payment, Date.now())) {
      const link = toPaymentLink(payment, reused);
      if (link === null) throw paymentsUnavailable(); // a replay of a link that never got its session (closed by now)
      return { status, link };
    }

    const { successUrl, cancelUrl } = paymentReturnUrls(this.config.PAYMENT_RETURN_URL);
    let session: { id: string; url: string; expiresAt: number };
    try {
      session = await this.provider.createCheckoutSession({
        paymentId: payment.id,
        invoiceNumber: opened.invoiceNumber,
        amountMinor: payment.amountMinor,
        expiresAt: linkExpiresAt(Date.parse(payment.createdAt)),
        successUrl,
        cancelUrl,
      });
    } catch (err) {
      const pe = err instanceof ProviderError ? err : new ProviderError("unknown", "UnknownError", null, null);
      this.log.warn({ msg: "checkout session not created", paymentId: payment.id, ...pe.toLog() });
      if (pe.outcome === "refused") await this.closeAfterRefusal(caller, payment);
      throw paymentsUnavailable(pe.outcome === "refused" ? undefined : "The payment page could not be reached. Try again with the same request in a minute.");
    }

    const attached = await this.callerTx.run(caller, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ r: unknown }>>`SELECT app_attach_checkout_session(${payment.id}::uuid, ${session.id}, ${session.url}, ${new Date(session.expiresAt * 1000)}::timestamptz) AS r`;
      return AttachResult.parse(rows[0]?.r);
    }).catch(async (err: unknown) => {
      if (mentionsIndex(err, "payments_provider_ref_global_key")) {
        // The provider handed back a session another payment already holds: never reuse a session. Close this one and answer 503.
        this.log.error({ msg: "checkout session already belongs to another payment", paymentId: payment.id, sessionId: session.id });
        await this.closeAfterRefusal(caller, payment);
        throw paymentsUnavailable();
      }
      if (err instanceof Error && /invalid checkout (?:session id|url|expiry)/.test(err.message)) {
        // The database refused what Stripe returned (e.g. a custom Checkout domain): our setup, not the caller's input.
        this.log.error({ msg: "checkout session refused by the database", paymentId: payment.id, sessionId: session.id });
        throw paymentsUnavailable();
      }
      throw err;
    });
    this.log.log({ msg: "checkout session attached", paymentId: payment.id, sessionId: session.id, attached: attached.attached });
    const link = toPaymentLink(attached.payment, reused);
    if (link === null) throw paymentsUnavailable();
    return { status, link };
  }

  /** Close a PENDING card payment the provider refused (`provider_error`), with its audit row. A failure here is logged, the 503 stands. */
  private async closeAfterRefusal(caller: Caller, payment: DbPayment): Promise<void> {
    try {
      await this.callerTx.run(caller, async (tx) => {
        const rows = await tx.$queryRaw<Array<{ r: unknown }>>`SELECT app_close_card_payment(${payment.id}::uuid, 'provider_error') AS r`;
        CloseResult.parse(rows[0]?.r);
        await this.audit.record({ action: "UPDATE", entity: "payment", entityId: payment.id, cityId: payment.cityId, after: { event: "payment_link.failed", failureCode: "provider_error" } });
      });
    } catch (err) {
      this.log.warn({ msg: "could not close a refused pay link (the sweeper will)", paymentId: payment.id, name: err instanceof Error ? err.name : "error" });
    }
  }

  /**
   * `POST /payments/:id/cancel-link` (§6 step 4): expire the session at the provider (outside a transaction), then app_close_card_payment
   * (`cancelled`) with the audit row `payment_link.cancelled`. A session the customer already paid answers 409 `payment_state_conflict`
   * (the webhook credits it). Cancelling an already-cancelled link answers it again.
   */
  async cancel(paymentId: string, caller: Caller): Promise<Payment> {
    if (!this.config.PAYMENTS_ENABLED) throw paymentsUnavailable();
    const current = await this.callerTx.run(caller, (tx) => this.loadCard(tx, paymentId, caller));
    if (current.status === "FAILED" && current.failureCode === "cancelled") return toPayment(current);
    if (current.status !== "PENDING") throw conflict("payment_state_conflict", DETAIL.payment_state_conflict);
    if (current.providerRef !== null) {
      let state: string;
      try {
        state = await this.provider.expireCheckoutSession(current.providerRef);
      } catch (err) {
        const pe = err instanceof ProviderError ? err : new ProviderError("unknown", "UnknownError", null, null);
        this.log.warn({ msg: "checkout session not expired", paymentId, sessionId: current.providerRef, ...pe.toLog() });
        throw paymentsUnavailable("The payment page could not be reached to cancel the link. Try again in a minute.");
      }
      if (state === "complete") throw conflict("payment_state_conflict", DETAIL.link_already_paid);
      // SEC-55: only a session Stripe says is expired may be closed here, or the customer could still pay a "cancelled" link.
      if (state !== "expired") throw paymentsUnavailable("The link could not be cancelled yet. Try again in a minute.");
    }
    return this.callerTx.run(caller, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ r: unknown }>>`SELECT app_close_card_payment(${paymentId}::uuid, 'cancelled') AS r`;
      const closed = CloseResult.parse(rows[0]?.r);
      await this.audit.record({
        action: "UPDATE",
        entity: "payment",
        entityId: paymentId,
        cityId: closed.payment.cityId,
        before: { status: "PENDING" },
        after: { event: "payment_link.cancelled", status: closed.payment.status, invoiceId: closed.payment.invoiceId },
      });
      const row = await tx.payment.findFirst({ where: { id: paymentId } });
      if (!row) throw paymentNotFound();
      return toPayment(row);
    });
  }

  private async loadCard(tx: Tx, paymentId: string, caller: Caller) {
    const row = await tx.payment.findFirst({ where: { id: paymentId } });
    if (!row || !canAccessCity(caller.principal, row.cityId)) throw paymentNotFound();
    if (row.method !== "CARD" || row.kind !== "PAYMENT") throw conflict("payment_state_conflict", DETAIL.payment_state_conflict);
    return row;
  }
}

function mentionsIndex(err: unknown, name: string): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { message?: unknown; meta?: Record<string, unknown> };
  if (typeof e.message === "string" && e.message.includes(name)) return true;
  return Object.values(e.meta ?? {}).some((v) => typeof v === "string" && v.includes(name));
}
