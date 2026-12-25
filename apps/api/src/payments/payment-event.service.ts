import { Inject, Injectable, Logger } from "@nestjs/common";
import { decidePaymentEvent, type PaymentProviderEvent, type StripeHandledEventType } from "@dispatchly/shared";
import { DbContextService } from "../db/db-context.service.js";
import { PAYMENT_MESSAGE_PORT, type PaymentMessagePort } from "./payment-message.js";
import { ApplyResult, BeginResult, decisionJson, eventFacts, refusedCheck, targetFromBegin } from "./payment-db.js";

/** What happened to one verified event. Logged with the event id and type only. */
export type PaymentEventOutcome =
  | { result: "duplicate" }
  | { result: "unknown_target" }
  | { result: "applied"; action: string; reason: string | null; anomaly: string | null; paymentId: string | null; invoiceStatus: string | null };

/** The database refused the TypeScript decision (42501): a defect in our code, never applied. The webhook answers 500 so Stripe retries. */
export class DecisionRefusedError extends Error {
  constructor(readonly eventId: string, readonly check: string) {
    super(`payment event decision refused: ${check}`);
    this.name = "DecisionRefusedError";
  }
}

/**
 * THE path every verified payment event takes: the Stripe webhook and the payment sweeper both call `process` (docs/PAYMENTS.md §2 step 5,
 * §6 step 5, SEC-45). ONE no-context transaction (READ COMMITTED, DB_TX_TIMEOUT_MS), never a user's and never SYSTEM:
 *   1. app_payment_event_begin(provider, eventId, type, facts): inserts webhook_events first (duplicate = stop), finds the target by the
 *      event's own provider reference across companies, locks it and stores the facts, the locked ids and txid_current() on the row;
 *   2. decidePaymentEvent(event, target): the pure state machine, on the rows read after the lock;
 *   3. app_payment_event_apply(eventId, decision): re-checks the decision against the stored facts and the locked rows, applies it,
 *      recomputes the invoice (job DONE -> PAID only on a PAID invoice), writes the anomaly and marks the event processed.
 * No provider call happens inside it. A unique violation on a Stripe id inside apply already comes back as NOOP + DUPLICATE anomaly
 * (the database catches only its three named indexes); any other error rolls everything back, the webhook_events row included.
 */
@Injectable()
export class PaymentEventService {
  private readonly log = new Logger(PaymentEventService.name);

  constructor(
    private readonly db: DbContextService,
    @Inject(PAYMENT_MESSAGE_PORT) private readonly messages: PaymentMessagePort,
  ) {}

  async process(eventId: string, type: StripeHandledEventType, event: PaymentProviderEvent): Promise<PaymentEventOutcome> {
    const facts = JSON.stringify(eventFacts(event));
    let companyId: string | null = null;
    let decided: { action: string; reason: string | null; anomaly: string | null } | null = null;
    try {
      const outcome = await this.db.runWithoutContext(async (tx): Promise<PaymentEventOutcome> => {
        const begun = await tx.$queryRaw<Array<{ r: unknown }>>`SELECT app_payment_event_begin('stripe', ${eventId}, ${type}, ${facts}::jsonb) AS r`;
        const found = BeginResult.parse(begun[0]?.r);
        if (found.result !== "found") return found;
        companyId = found.companyId;
        const decision = decidePaymentEvent(event, targetFromBegin(found));
        decided = { action: decision.action, reason: decision.action === "NOOP" ? decision.reason : null, anomaly: decision.anomaly?.kind ?? null };
        const applied = await tx.$queryRaw<Array<{ r: unknown }>>`SELECT app_payment_event_apply(${eventId}, ${JSON.stringify(decisionJson(decision))}::jsonb) AS r`;
        const done = ApplyResult.parse(applied[0]?.r);
        // A unique violation inside apply comes back as NOOP + DUPLICATE (the database rewrote it): report what was actually applied.
        const rewritten = done.action !== decision.action;
        return {
          result: "applied",
          action: done.action,
          reason: rewritten ? "duplicate_reference" : decided.reason,
          anomaly: rewritten ? "DUPLICATE" : decided.anomaly,
          paymentId: done.paymentId,
          invoiceStatus: done.invoiceStatus ?? null,
        };
      });
      this.log.log({ msg: "payment event", eventId, type, ...summary(outcome) });
      if (outcome.result === "applied" && outcome.action === "PAYMENT_SUCCEEDED" && outcome.paymentId !== null && companyId !== null) {
        // After the commit and never awaited: a slow Redis must not hold up Stripe. A lost job is caught up by the next sweep.
        const { paymentId } = outcome;
        void this.messages.enqueue({ companyId, paymentId }).catch(() => this.log.warn({ msg: "payment message not queued (the sweep will write it)", paymentId }));
      }
      return outcome;
    } catch (err) {
      const check = refusedCheck(err);
      if (check !== null) {
        const d = decided as { action: string } | null;
        this.log.error({ msg: "payment event decision refused by the database", eventId, type, action: d?.action ?? null, check });
        throw new DecisionRefusedError(eventId, check);
      }
      throw err;
    }
  }
}

function summary(o: PaymentEventOutcome): Record<string, unknown> {
  if (o.result !== "applied") return { result: o.result };
  return { result: o.result, action: o.action, reason: o.reason, anomaly: o.anomaly, paymentId: o.paymentId, invoiceStatus: o.invoiceStatus };
}
