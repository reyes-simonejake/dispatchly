import { Inject, Injectable, Logger } from "@nestjs/common";
import type { PublicLeadInput, PublicLeadReceipt } from "@dispatchly/shared";
import { deriveFingerprintKey } from "../auth/refresh-token.js";
import { tooManyRequests } from "../common/rate-limit.guard.js";
import { extractSqlState } from "../common/db-errors.js";
import { RateLimitService, type SharedLimiter } from "../ratelimit/rate-limit.service.js";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { DbContextService } from "../db/db-context.service.js";
import { QUEUE_PORT, type QueuePort } from "../queue/queue.port.js";
import { honeypotTripped, intakeFingerprint } from "./fingerprint.js";

/** Leads one client address may submit per hour (also enforced inside the database function). */
export const INTAKE_MAX_PER_HOUR = 5;

/** Retry-After for a device the database refused when the hint has no window for it (restart, Redis flush): 10 minutes. */
export const DEVICE_WAIT_FALLBACK_SEC = 600;

interface IntakeRow {
  leadId: string;
  companyId: string;
  cityId: string;
  customerId: string;
  customerCreated: boolean;
  leadCreated: boolean;
  slaDueAt: Date;
  createdAt: Date;
}

/**
 * Public lead intake. No session exists, so nothing here can read a table: the only database call is
 * `app_public_lead_intake`, a SECURITY DEFINER function that resolves the company from the widget key, validates
 * and caps every field, rate-limits by fingerprint, finds or creates the customer, applies the double-submit
 * guard and inserts ONE lead and ONE timeline event. Routing is queued (BullMQ), never done inline.
 *
 * The answer never varies with what happened (new, duplicate, honeypot): a bot or a prober learns nothing.
 * Contact details are not logged anywhere in this file.
 */
@Injectable()
export class IntakeService {
  private readonly log = new Logger(IntakeService.name);
  private readonly fingerprintKey: Buffer;
  /** SEC-16: stored form leads per company (widget key) per hour, whatever addresses they come from. Shared (Redis); closed when it is down. */
  private readonly companyCeiling: SharedLimiter;
  /**
   * Mirrors the database's per-device hourly count, only to tell a refused visitor HOW LONG to wait: the database
   * says "no" (P0429) but not for how long. Counted when a lead is stored, so it opens at the same moment as the
   * oldest of the device's leads leaves the database's hour. A hint, never the rule: it never refuses anything.
   */
  private readonly deviceHour: SharedLimiter;

  constructor(
    private readonly db: DbContextService,
    @Inject(QUEUE_PORT) private readonly queue: QueuePort,
    @Inject(APP_CONFIG) config: AppConfig,
    limits: RateLimitService,
  ) {
    this.fingerprintKey = deriveFingerprintKey(config.JWT_REFRESH_SECRET);
    this.companyCeiling = limits.limiter("intake:company-hour", config.INTAKE_COMPANY_MAX_PER_HOUR, 60 * 60, { onDown: "closed" });
    this.deviceHour = limits.limiter("intake:device-hour", INTAKE_MAX_PER_HOUR, 60 * 60);
  }

  async submit(input: PublicLeadInput, client: { ip: string | undefined }): Promise<PublicLeadReceipt> {
    const receipt: PublicLeadReceipt = { status: "received" };
    if (honeypotTripped(input.website)) return receipt; // looks like success; nothing is stored

    // Looked at before, counted only after a lead was stored, so refused posts cannot use up a company's hour.
    const ceiling = await this.companyCeiling.peek(input.widgetKey);
    if (!ceiling.allowed) throw tooManyRequests(ceiling.retryAfterSec);

    const fingerprint = intakeFingerprint(this.fingerprintKey, client.ip);
    const attribution = JSON.stringify(input.attribution);
    const rows = await this.db
      .runPreSession((tx) =>
        tx.$queryRaw<IntakeRow[]>`
        SELECT * FROM app_public_lead_intake(
          ${input.widgetKey}, ${input.cityId}::uuid, ${input.serviceId}::uuid, ${input.name}, ${input.phone},
          ${input.email ?? null}, ${input.message ?? null}, ${attribution}::jsonb, NULL::"LeadChannel",
          ${fingerprint}, ${INTAKE_MAX_PER_HOUR}::int)`,
      )
      .catch(async (err: unknown) => {
        // The database refused this device (its hourly count). Say how long, not just "later".
        if (extractSqlState(err) === "P0429") throw tooManyRequests(await this.deviceWait(fingerprint));
        throw err;
      });
    const row = rows[0];
    if (row?.leadCreated) {
      await this.companyCeiling.hit(input.widgetKey);
      await this.deviceHour.hit(fingerprint).catch(() => undefined); // a hint only: never fail a saved lead over it
      // The lead is saved. If Redis is unreachable the per-company sweep routes it within a minute, so this
      // failure must not turn a saved lead into an error for the visitor.
      await this.queue.enqueueRoute({ companyId: row.companyId, leadId: row.leadId }).catch((err: Error) => {
        this.log.warn(`could not queue routing for lead ${row.leadId}: ${err.name}`);
      });
    }
    return receipt;
  }

  /** Seconds until this device's hour opens again: the hint's window when it has one, else a safe middle value. */
  private async deviceWait(fingerprint: string): Promise<number> {
    const hint = await this.deviceHour.peek(fingerprint).catch(() => null);
    return hint && !hint.allowed ? hint.retryAfterSec : DEVICE_WAIT_FALLBACK_SEC;
  }
}
