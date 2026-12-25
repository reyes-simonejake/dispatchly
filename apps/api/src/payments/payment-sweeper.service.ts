import { Inject, Injectable, Logger } from "@nestjs/common";
import { normalizeStripeEvent, type PaymentProviderEvent, type RefundStatus } from "@dispatchly/shared";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { DbContextService } from "../db/db-context.service.js";
import { UnresolvedRefundRow } from "./payment-db.js";
import { PaymentEventService } from "./payment-event.service.js";
import { PAYMENT_PROVIDER, type PaymentProvider, ProviderError, type ProviderRefund } from "./payment-provider.js";

/** A refund with no provider reference is failed only after this long with nothing at the provider (SEC-50). */
export const REFUND_GIVE_UP_MINUTES = 24 * 60;
/**
 * The no-context lister of attached card links past their expiry + grace that the sweeper needs for §6 step 5 (asked of role-db). Until the
 * database has it, that step is skipped (Stripe's own `checkout.session.expired` webhook and the next pay-link call close such links).
 */
export const EXPIRED_LINKS_FUNCTION = "app_card_links_past_expiry(timestamptz,integer)";

export interface SweepReport {
  unattachedClosed: number;
  expiredLinksChecked: number;
  refundsChecked: number;
  refundsSettled: number;
  refundsFailed: number;
  refundsFlagged: number;
}

/** Pure. A provider refund's status in our terms (the same mapping as normalizeStripeEvent). */
export function refundStatusOf(status: string): RefundStatus {
  return status === "succeeded" ? "SUCCEEDED" : status === "failed" || status === "canceled" ? "FAILED" : "PENDING";
}

/**
 * Pure. The event the sweeper feeds through PaymentEventService for a refund it read from the provider's API (authenticated by our key over
 * TLS, never from a request). Its id is deterministic per refund and status, so a later sweep of the same state is a webhook_events duplicate,
 * and a real webhook for the same refund afterwards finds it by reference (NOOP already_applied). Null when the object is not one of ours.
 */
export function sweptRefundEvent(r: ProviderRefund, row: { refundId: string; paymentIntent: string }): { eventId: string; event: PaymentProviderEvent } | null {
  if (!/^(re|pyr)_[A-Za-z0-9_]{1,200}$/.test(r.id) || !/^[A-Za-z]{3}$/.test(r.currency) || !Number.isSafeInteger(r.amountMinor) || r.amountMinor < 0) return null;
  if (r.paymentIntent !== null && r.paymentIntent !== row.paymentIntent) return null;
  const status = refundStatusOf(r.status);
  return {
    eventId: `evt_sweep_${r.id}_${status.toLowerCase()}`,
    event: {
      kind: "REFUND",
      refundRef: r.id,
      intentId: row.paymentIntent,
      amountMinor: r.amountMinor,
      currency: r.currency.toUpperCase(),
      status,
      refundHint: row.refundId,
      occurredAt: new Date(Math.max(0, Math.trunc(r.created)) * 1000),
    },
  };
}

/** Pure (SEC-45, §14 API item 8). The newest event from `events.list` that is test mode, of the asked type, and about exactly this session. */
export function pickSessionEvent(events: readonly unknown[], type: string, sessionId: string): unknown {
  for (const e of events) {
    if (typeof e !== "object" || e === null) continue;
    const ev = e as { livemode?: unknown; type?: unknown; data?: { object?: { id?: unknown } } };
    if (ev.livemode !== false || ev.type !== type || ev.data?.object?.id !== sessionId) continue;
    return e;
  }
  return null;
}

/**
 * The payment sweeper (docs/PAYMENTS.md §6 step 5, §7, SEC-45, SEC-50), run by the `payments:sweep-links` repeatable job every 15 minutes.
 * It NEVER uses runAsSystem: every database step is a plain no-context transaction calling the functions the database built for it, and
 * every payment event goes through THE SAME PaymentEventService as the webhook. Provider calls happen outside any transaction. Each step is
 * independent: one failing is logged and the others still run.
 *   1. app_sweep_card_payments(now): links that never got a session (older than 5 minutes) close as FAILED `provider_error`.
 *   2. Attached links past expiry + grace (needs the database lister): read the session at the provider; expired or paid -> fetch the real
 *      event with events.list, keep it only when livemode is false and its object is that session, and feed it through the event path.
 *   3. PENDING card refunds with no reference older than 1 hour (app_refunds_unresolved): re-send to the provider with the SAME key only
 *      while the database marks them recallable (< 23 h), otherwise look them up (refunds.list matched on our refund id); a found refund is
 *      fed through the event path; nothing at the provider after 24 hours -> app_fail_unresolved_refund.
 *   4. app_flag_stale_refunds(now): any PENDING refund older than 24 hours gets one REFUND_UNMATCHED anomaly.
 */
@Injectable()
export class PaymentSweeper {
  private readonly log = new Logger(PaymentSweeper.name);

  constructor(
    private readonly db: DbContextService,
    private readonly events: PaymentEventService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async run(now: Date = new Date()): Promise<SweepReport> {
    const report: SweepReport = { unattachedClosed: 0, expiredLinksChecked: 0, refundsChecked: 0, refundsSettled: 0, refundsFailed: 0, refundsFlagged: 0 };
    await this.step("close unattached links", async () => {
      const rows = await this.db.runWithoutContext((tx) => tx.$queryRaw<Array<{ n: number }>>`SELECT app_sweep_card_payments(${now}::timestamptz) AS n`);
      report.unattachedClosed = Number(rows[0]?.n ?? 0);
    });
    if (this.config.PAYMENTS_ENABLED) {
      await this.step("expired links", async () => {
        report.expiredLinksChecked = await this.sweepExpiredLinks(now);
      });
      await this.step("unresolved refunds", async () => {
        Object.assign(report, await this.sweepRefunds(now));
      });
    }
    await this.step("flag stale refunds", async () => {
      const rows = await this.db.runWithoutContext((tx) => tx.$queryRaw<Array<{ n: number }>>`SELECT app_flag_stale_refunds(${now}::timestamptz) AS n`);
      report.refundsFlagged = Number(rows[0]?.n ?? 0);
    });
    this.log.log({ msg: "payment sweep", ...report });
    return report;
  }

  /** Step 2. Returns how many sessions were looked at. */
  async sweepExpiredLinks(now: Date): Promise<number> {
    const links = await this.db.runWithoutContext(async (tx) => {
      const exists = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT to_regprocedure(${EXPIRED_LINKS_FUNCTION}) IS NOT NULL AS "ok"`;
      if (exists[0]?.ok !== true) return [];
      return tx.$queryRaw<Array<{ paymentId: string; sessionId: string }>>`SELECT t."paymentId"::text AS "paymentId", t."sessionId" FROM app_card_links_past_expiry(${now}::timestamptz, 200) AS t`;
    });
    for (const link of links) await this.resolveSession(link.sessionId);
    return links.length;
  }

  /** Reads one session at the provider and, when it reached a final state, feeds the provider's own event for it through the event path. */
  async resolveSession(sessionId: string): Promise<"open" | "applied" | "no_event"> {
    try {
      const state = await this.provider.retrieveCheckoutSessionState(sessionId);
      if (state === "open") return "open";
      const type = state === "expired" ? "checkout.session.expired" : "checkout.session.completed";
      const picked = await this.provider.findEvent(type, (e) => pickSessionEvent([e], type, sessionId) !== null);
      const n = picked === null ? null : normalizeStripeEvent(picked);
      if (n === null || !n.ok) {
        // A finished session we cannot settle: a person must compare it with Stripe before a new link is made (SEC-61).
        this.log.warn({ msg: "session finished at the provider but no usable event was found", sessionId, state });
        return "no_event";
      }
      await this.events.process(n.eventId, n.type, n.event);
      return "applied";
    } catch (err) {
      this.logFailure("session not resolved", err, { sessionId });
      return "no_event";
    }
  }

  /** Step 3 (SEC-50). */
  async sweepRefunds(now: Date): Promise<Pick<SweepReport, "refundsChecked" | "refundsSettled" | "refundsFailed">> {
    const out = { refundsChecked: 0, refundsSettled: 0, refundsFailed: 0 };
    const raw = await this.db.runWithoutContext((tx) =>
      tx.$queryRaw<unknown[]>`SELECT "refundId", "paymentIntent", "amountMinor", "createdAt", "ageMinutes", "recallable" FROM app_refunds_unresolved(${now}::timestamptz, 50)`,
    );
    for (const item of raw) {
      const parsed = UnresolvedRefundRow.safeParse(item);
      if (!parsed.success) continue;
      const row = parsed.data;
      out.refundsChecked += 1;
      try {
        let found: ProviderRefund | null;
        if (row.recallable) {
          // Same key `refund:<id>`: the provider returns the refund it already made, or makes it now if the first request never arrived.
          found = await this.provider.createRefund({ refundId: row.refundId, paymentIntent: row.paymentIntent, amountMinor: row.amountMinor });
        } else {
          found = (await this.provider.listRefunds(row.paymentIntent)).find((r) => r.refundHint === row.refundId) ?? null;
        }
        const swept = found === null ? null : sweptRefundEvent(found, row);
        if (swept !== null) {
          const outcome = await this.events.process(swept.eventId, "refund.updated", swept.event);
          if (outcome.result === "applied" && outcome.action === "REFUND_SETTLE") out.refundsSettled += 1;
          continue;
        }
        if (row.ageMinutes >= REFUND_GIVE_UP_MINUTES) {
          const failed = await this.db.runWithoutContext((tx) =>
            tx.$queryRaw<Array<{ ok: boolean }>>`SELECT app_fail_unresolved_refund(${row.refundId}::uuid, ${now}::timestamptz) AS "ok"`,
          );
          if (failed[0]?.ok === true) out.refundsFailed += 1;
        }
      } catch (err) {
        this.logFailure("refund not resolved", err, { refundId: row.refundId });
      }
    }
    return out;
  }

  private async step(name: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      this.logFailure(`sweep step failed: ${name}`, err, {});
    }
  }

  private logFailure(msg: string, err: unknown, ids: Record<string, string>): void {
    if (err instanceof ProviderError) this.log.warn({ msg, ...ids, ...err.toLog() });
    else this.log.warn({ msg, ...ids, name: err instanceof Error ? err.name : "error" });
  }
}
