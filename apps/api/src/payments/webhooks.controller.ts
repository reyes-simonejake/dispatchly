import { Controller, HttpCode, Inject, Logger, Post, Req } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { normalizeStripeEvent, type WebhookAck } from "@dispatchly/shared";
import type { Request } from "express";
import { Public } from "../auth/decorators.js";
import { mapDatabaseError } from "../common/db-errors.js";
import { ProblemException } from "../common/problem-details.js";
import { RateLimit } from "../common/rate-limit.guard.js";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { DecisionRefusedError, PaymentEventService } from "./payment-event.service.js";
import { paymentsUnavailable } from "./payment-problems.js";
import { WEBHOOK_RATE_LIMIT } from "./webhook-front-door.js";
import { verifyStripeWebhook } from "./webhook-verify.js";

const ACK: WebhookAck = { received: true };

const signatureInvalid = () =>
  new ProblemException({ type: "about:blank", title: "Bad Request", status: 400, detail: "The webhook signature is missing or invalid.", code: "webhook_signature_invalid" });

/**
 * `POST /webhooks/stripe` (docs/PAYMENTS.md §2). Public (no JWT), no tenant transaction, no CORS allowance, and kept out of the OpenAPI
 * "try it" document on purpose (§2: it only accepts Stripe-signed bodies; its contract is §2.1 and the `WebhookAck` schema). Its own rate
 * limit and the raw-body parser run in front of it (webhook-front-door.ts), so this route has its own limit instead of the global one.
 *
 * What it answers, so Stripe retries correctly (§2.1): 200 for applied, no-op, duplicate, unknown target, unhandled, not ours, livemode and
 * every business mismatch; 400 for a bad signature or an unparseable handled event; 503 when payments are off or the database cannot take
 * it (rolled back, Stripe retries); 500 when the database refused our decision (a code defect, logged with the event id and the check).
 * Logs carry the event id, type, decision and our own ids, never the body, the signature header, an email or a card detail.
 */
@ApiExcludeController()
@Controller("webhooks")
export class WebhooksController {
  private readonly log = new Logger(WebhooksController.name);

  constructor(
    private readonly events: PaymentEventService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  // SEC-58: the front door matches one exact path; Express also routes `/Webhooks/Stripe/` here, so the handler counts too.
  @RateLimit({ ...WEBHOOK_RATE_LIMIT, onDown: "closed" })
  @Post("stripe")
  @HttpCode(200)
  async stripe(@Req() req: Request): Promise<WebhookAck> {
    if (!this.config.PAYMENTS_ENABLED || !this.config.STRIPE_WEBHOOK_SECRET) throw paymentsUnavailable();
    const verified = verifyStripeWebhook(
      req.body,
      req.headers["stripe-signature"],
      this.config.STRIPE_WEBHOOK_SECRET,
      this.config.STRIPE_WEBHOOK_TOLERANCE_SECONDS,
      Math.floor(Date.now() / 1000),
    );
    if (!verified.ok) {
      this.log.warn({ msg: "stripe webhook refused", reason: verified.reason });
      throw signatureInvalid();
    }
    const n = normalizeStripeEvent(verified.json);
    if (!n.ok) {
      if (n.reason === "livemode") {
        // A whsec_ secret carries no mode: this is the real test-mode guard. Nothing is written, before any database call.
        this.log.error({ msg: "stripe_livemode_event", eventId: n.eventId });
        return ACK;
      }
      if (n.reason === "malformed") {
        this.log.warn({ msg: "stripe webhook event unsupported", eventId: n.eventId });
        throw new ProblemException({ type: "about:blank", title: "Bad Request", status: 400, detail: "The event is not supported.", code: "webhook_event_unsupported" });
      }
      this.log.log({ msg: "stripe webhook ignored", eventId: n.eventId, reason: n.reason });
      return ACK;
    }
    try {
      await this.events.process(n.eventId, n.type, n.event);
      return ACK;
    } catch (err) {
      if (err instanceof DecisionRefusedError) {
        throw new ProblemException({ type: "about:blank", title: "Internal Server Error", status: 500, detail: "Something went wrong on our side.", code: "internal_error" });
      }
      const mapped = mapDatabaseError(err);
      if (mapped && mapped.status === 503) {
        this.log.warn({ msg: "stripe webhook deferred", eventId: n.eventId, type: n.type, code: mapped.code });
        throw new ProblemException({ type: "about:blank", title: "Service Unavailable", status: 503, detail: "Try again shortly.", code: mapped.code }, 30);
      }
      // Anything else (a shape the database refused, an unexpected unique violation) is a logged 500: Stripe retries, nothing was written.
      this.log.error({ msg: "stripe webhook failed", eventId: n.eventId, type: n.type, code: mapped?.code ?? null, name: err instanceof Error ? err.name : "error" });
      throw new ProblemException({ type: "about:blank", title: "Internal Server Error", status: 500, detail: "Something went wrong on our side.", code: "internal_error" });
    }
  }
}
