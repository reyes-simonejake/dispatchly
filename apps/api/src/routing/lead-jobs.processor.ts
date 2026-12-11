import { Inject, Injectable, Logger } from "@nestjs/common";
import { QUEUE_PORT, type QueuePort, ROUTE_LEAD, RouteLeadData, SLA_CHECK, SLA_SWEEP, SlaCheckData, SlaSweepData } from "../queue/queue.port.js";
import { type RouteOutcome, RoutingService } from "./routing.service.js";

export interface SweepResult {
  checked: number;
  assigned: number;
  escalated: number;
  failed: number;
}

/**
 * What a worker does with each job. A plain class (no BullMQ types) so it is tested without Redis. Payloads are
 * validated again here because they come out of Redis. Every branch is idempotent: RoutingService re-reads the lead
 * and skips when it has moved on, and re-scheduling uses deterministic job ids, so a retry or a duplicate is harmless.
 * Logs carry ids and counts only, never names, phones or emails.
 */
@Injectable()
export class LeadJobProcessor {
  private readonly log = new Logger(LeadJobProcessor.name);

  constructor(
    private readonly routing: RoutingService,
    @Inject(QUEUE_PORT) private readonly queue: QueuePort,
  ) {}

  async handle(name: string, data: unknown, now: Date = new Date()): Promise<unknown> {
    switch (name) {
      case ROUTE_LEAD: {
        const d = RouteLeadData.parse(data);
        const outcome = await this.routing.routeNewLead(d.companyId, d.leadId, now);
        await this.followUp(d.companyId, outcome, now);
        // Make sure the safety net exists for this company (idempotent). Best effort: the lead is already routed.
        await this.queue.ensureSweeper(d.companyId).catch((err: Error) => this.log.warn(`ensureSweeper failed: ${err.name}`));
        return outcome;
      }
      case SLA_CHECK: {
        const d = SlaCheckData.parse(data);
        const outcome = await this.routing.slaReassign(d.companyId, d.leadId, now);
        await this.followUp(d.companyId, outcome, now);
        return outcome;
      }
      case SLA_SWEEP:
        return this.sweep(SlaSweepData.parse(data).companyId, now);
      default:
        throw new Error(`Unknown job ${name}`);
    }
  }

  /** Schedules the next deadline check for whatever the outcome left open. Throws on queue failure so the job retries. */
  private async followUp(companyId: string, outcome: RouteOutcome, now: Date): Promise<void> {
    if (outcome.result === "assigned") {
      await this.queue.scheduleSlaCheck({ companyId, leadId: outcome.leadId, dueAt: outcome.slaDueAt });
    } else if (outcome.slaDueAt && (outcome.result === "escalated" || outcome.reason === "already_routed" || outcome.reason === "not_due")) {
      await this.queue.scheduleSlaCheck({ companyId, leadId: outcome.leadId, dueAt: outcome.slaDueAt.getTime() > now.getTime() ? outcome.slaDueAt : new Date(now.getTime() + 60_000) });
    }
  }

  /** Safety net: anything overdue or stuck unrouted that a delayed job missed (Redis flushed, worker down). */
  private async sweep(companyId: string, now: Date): Promise<SweepResult> {
    const ids = await this.routing.findDue(companyId, now);
    const result: SweepResult = { checked: ids.length, assigned: 0, escalated: 0, failed: 0 };
    for (const leadId of ids) {
      try {
        let outcome = await this.routing.routeNewLead(companyId, leadId, now);
        if (outcome.result === "skipped" && outcome.reason === "already_routed") outcome = await this.routing.slaReassign(companyId, leadId, now);
        if (outcome.result === "assigned") result.assigned += 1;
        if (outcome.result === "escalated") result.escalated += 1;
        await this.followUp(companyId, outcome, now);
      } catch (err) {
        result.failed += 1;
        this.log.warn(`sweep: lead ${leadId} failed: ${describeFailure(err)}`);
      }
    }
    if (ids.length > 0) this.log.log(`sweep ${companyId}: ${JSON.stringify(result)}`);
    return result;
  }
}

/**
 * Pure. What to log about a failure: the error name plus the last line of its message, which for Prisma and
 * Postgres errors is the cause (e.g. "Unable to fit integer value"). The first lines echo the query and its
 * values, so they are never logged.
 */
export function describeFailure(err: unknown): string {
  if (!(err instanceof Error)) return "error";
  const last = err.message.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
  return last ? `${err.name}: ${last.slice(0, 160)}` : err.name;
}
