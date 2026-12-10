import { Injectable, Logger } from "@nestjs/common";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { insertLeadMessages, slaAlertRecipients } from "../messages/lead-notifications.js";
import { type CandidateRow, insertDecision, insertLeadEvent, loadCandidates, lockCityRouting } from "./lead-writes.js";
import { type RouteDecision, routeLead, ROUTING_RULE_VERSION } from "./engine.js";

export type SkipReason = "not_found" | "already_routed" | "closed" | "contacted" | "not_due" | "already_handled";

export type RouteOutcome =
  | { result: "assigned"; leadId: string; assigneeId: string; slaDueAt: Date; kind: string }
  /** Nobody could take it (or nobody else on a breach): the lead is visible as unassigned / escalated. */
  | { result: "escalated"; leadId: string; slaDueAt: Date | null }
  | { result: "skipped"; leadId: string; reason: SkipReason; slaDueAt: Date | null };

interface LeadState {
  id: string;
  companyId: string;
  cityId: string;
  serviceId: string;
  status: string;
  assigneeId: string | null;
  slaDueAt: Date | null;
  slaBreachedAt: Date | null;
  firstContactAt: Date | null;
  createdAt: Date;
}

/**
 * Applies the pure routing engine to real leads, under SYSTEM for ONE company (called from queue workers).
 * Every method is idempotent: it re-reads the lead under a per-city lock and does nothing when the lead has moved
 * on, so a retried or duplicated job changes nothing.
 */
@Injectable()
export class RoutingService {
  private readonly log = new Logger(RoutingService.name);

  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
  ) {}

  /** First assignment of a new lead (kind INITIAL, or CAPACITY / ESCALATED when nobody has room). */
  routeNewLead(companyId: string, leadId: string, now: Date = new Date()): Promise<RouteOutcome> {
    return this.db.runAsSystem(companyId, async (tx) => {
      const lead = await this.lockAndRead(tx, companyId, leadId);
      if (!lead) return { result: "skipped", leadId, reason: "not_found", slaDueAt: null };
      if (lead.status !== "NEW" || lead.assigneeId !== null) {
        return { result: "skipped", leadId, reason: "already_routed", slaDueAt: lead.firstContactAt ? null : lead.slaDueAt };
      }
      return this.routeUnassigned(tx, lead, now);
    });
  }

  /**
   * The SLA deadline passed. If nobody made first contact, reassign to the next eligible person (never the previous
   * owner) and tell the city manager; if there is nobody else, escalate and extend the clock. Safe to run twice.
   */
  slaReassign(companyId: string, leadId: string, now: Date = new Date()): Promise<RouteOutcome> {
    return this.db.runAsSystem(companyId, async (tx) => {
      const lead = await this.lockAndRead(tx, companyId, leadId);
      if (!lead) return { result: "skipped", leadId, reason: "not_found", slaDueAt: null };
      if (lead.firstContactAt) return { result: "skipped", leadId, reason: "contacted", slaDueAt: null };
      if (lead.status !== "NEW" && lead.status !== "ASSIGNED") return { result: "skipped", leadId, reason: "closed", slaDueAt: null };
      if (!lead.slaDueAt || lead.slaDueAt.getTime() > now.getTime()) return { result: "skipped", leadId, reason: "not_due", slaDueAt: lead.slaDueAt };
      if (lead.slaBreachedAt && lead.slaBreachedAt.getTime() >= lead.slaDueAt.getTime()) {
        return { result: "skipped", leadId, reason: "already_handled", slaDueAt: lead.slaDueAt };
      }
      if (lead.assigneeId === null) return this.routeUnassigned(tx, lead, now);
      return this.reassignAfterBreach(tx, lead, lead.assigneeId, now);
    });
  }

  /** Lead ids that need a worker right now: overdue without contact, or still unrouted after a grace period. */
  findDue(companyId: string, now: Date = new Date(), limit = 50): Promise<string[]> {
    return this.db.runAsSystem(companyId, async (tx) => {
      const grace = new Date(now.getTime() - 30_000);
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM leads
         WHERE "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL AND "firstContactAt" IS NULL
           AND status IN ('NEW', 'ASSIGNED')
           AND (
             ("slaDueAt" < ${now} AND ("slaBreachedAt" IS NULL OR "slaBreachedAt" < "slaDueAt"))
             OR (status = 'NEW' AND "assigneeId" IS NULL AND "createdAt" < ${grace})
           )
         ORDER BY "createdAt"
         LIMIT ${limit}`;
      return rows.map((r) => r.id);
    });
  }

  private async lockAndRead(tx: Tx, companyId: string, leadId: string): Promise<LeadState | null> {
    const peek = await tx.lead.findFirst({ where: { id: leadId, companyId, deletedAt: null }, select: { cityId: true } });
    if (!peek) return null;
    await lockCityRouting(tx, peek.cityId);
    // Read again AFTER the lock: another worker may have routed it while we waited.
    return tx.lead.findFirst({
      where: { id: leadId, companyId, deletedAt: null },
      select: { id: true, companyId: true, cityId: true, serviceId: true, status: true, assigneeId: true, slaDueAt: true, slaBreachedAt: true, firstContactAt: true, createdAt: true },
    });
  }

  private async cityAndSla(tx: Tx, lead: LeadState): Promise<{ timezone: string; slaMinutes: number }> {
    const [city, company] = await Promise.all([
      tx.city.findFirst({ where: { id: lead.cityId, companyId: lead.companyId }, select: { timezone: true } }),
      tx.company.findFirst({ where: { id: lead.companyId }, select: { leadSlaMinutes: true } }),
    ]);
    return { timezone: city?.timezone ?? "Asia/Manila", slaMinutes: company?.leadSlaMinutes ?? 15 };
  }

  private toRequestCandidates(rows: CandidateRow[]) {
    return rows.map((r) => ({ ...r, openLeads: Number(r.openLeads) }));
  }

  private async routeUnassigned(tx: Tx, lead: LeadState, now: Date): Promise<RouteOutcome> {
    const { timezone, slaMinutes } = await this.cityAndSla(tx, lead);
    const rows = await loadCandidates(tx, lead.cityId, lead.serviceId);
    const elapsedMs = now.getTime() - lead.createdAt.getTime();
    const decision = routeLead({
      mode: "INITIAL",
      candidates: this.toRequestCandidates(rows),
      now,
      timezone,
      slaMinutes,
      slaClockStart: lead.createdAt,
      elapsedMs,
    });

    if (decision.assigneeId === null) {
      // Log "nobody available" once; the sweep retries quietly until someone has room.
      const last = await tx.leadRoutingDecision.findFirst({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" }, select: { kind: true, assigneeId: true } });
      if (!(last?.kind === "ESCALATED" && last.assigneeId === null)) {
        await insertDecision(tx, this.row(lead, decision, null, elapsedMs));
        await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "STATUS", text: decision.explanation });
        await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "NOTE", text: this.managerNote(rows, "No one could take this lead. Manager attention needed.") });
      }
      // Overdue with nobody to take it: tell the managers, once per deadline (the sweep comes back every minute).
      if (lead.slaDueAt && lead.slaDueAt.getTime() <= now.getTime()) {
        await this.alertManagers(tx, lead, "A lead has no owner and its response time has passed. Manager attention needed.", now);
      }
      return { result: "escalated", leadId: lead.id, slaDueAt: lead.slaDueAt };
    }

    await insertDecision(tx, this.row(lead, decision, null, elapsedMs));
    await tx.lead.update({
      where: { id: lead.id },
      data: { assigneeId: decision.assigneeId, status: "ASSIGNED", slaDueAt: decision.slaDueAt! },
      select: { id: true },
    });
    await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "ASSIGNED", text: decision.explanation });
    await this.audit.record({
      action: "UPDATE",
      entity: "lead",
      entityId: lead.id,
      cityId: lead.cityId,
      before: { status: lead.status, assigneeId: null },
      after: { status: "ASSIGNED", assigneeId: decision.assigneeId, routing: decision.kind },
    });
    return { result: "assigned", leadId: lead.id, assigneeId: decision.assigneeId, slaDueAt: decision.slaDueAt!, kind: decision.kind };
  }

  private async reassignAfterBreach(tx: Tx, lead: LeadState, previousId: string, now: Date): Promise<RouteOutcome> {
    const { timezone, slaMinutes } = await this.cityAndSla(tx, lead);
    const rows = await loadCandidates(tx, lead.cityId, lead.serviceId);
    const previous = await tx.user.findFirst({ where: { id: previousId, companyId: lead.companyId }, select: { name: true } });
    const prevName = previous?.name ?? "the previous owner";
    const elapsedMs = now.getTime() - lead.createdAt.getTime();
    const decision = routeLead({
      mode: "SLA_BREACH",
      candidates: this.toRequestCandidates(rows),
      now,
      timezone,
      slaMinutes,
      slaClockStart: now,
      elapsedMs,
      excludeUserIds: [previousId],
    });
    const breachText = `SLA breached: ${prevName} did not make first contact within ${slaMinutes} minutes.`;
    await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "STATUS", text: breachText });

    if (decision.assigneeId === null) {
      // Nobody else: keep the owner, extend the clock so the sweep does not loop, and say so.
      const nextDue = new Date(now.getTime() + slaMinutes * 60_000);
      await insertDecision(tx, this.row(lead, decision, previousId, elapsedMs));
      await tx.lead.update({ where: { id: lead.id }, data: { slaBreachedAt: now, slaDueAt: nextDue }, select: { id: true } });
      await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "NOTE", text: this.managerNote(rows, `No one else was available to take over from ${prevName}. Manager attention needed.`) });
      await this.alertManagers(tx, lead, `${breachText} No one else was available to take over. Manager attention needed.`, now);
      await this.audit.record({ action: "UPDATE", entity: "lead", entityId: lead.id, cityId: lead.cityId, before: { slaDueAt: lead.slaDueAt?.toISOString() ?? null }, after: { slaBreached: true, escalated: true, slaDueAt: nextDue.toISOString() } });
      return { result: "escalated", leadId: lead.id, slaDueAt: nextDue };
    }

    await insertDecision(tx, this.row(lead, decision, previousId, elapsedMs));
    await tx.lead.update({
      where: { id: lead.id },
      data: { assigneeId: decision.assigneeId, status: "ASSIGNED", slaDueAt: decision.slaDueAt!, slaBreachedAt: now },
      select: { id: true },
    });
    await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "ASSIGNED", text: decision.explanation });
    await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "NOTE", text: this.managerNote(rows, `Reassigned from ${prevName} to ${decision.assigneeName}.`) });
    await this.alertManagers(tx, lead, `${breachText} Reassigned to ${decision.assigneeName}.`, now);
    const newOwner = await tx.user.findFirst({ where: { id: decision.assigneeId, companyId: lead.companyId }, select: { id: true, email: true } });
    await insertLeadMessages(tx, {
      kind: "LEAD_REASSIGNED",
      lead,
      recipients: newOwner ? [newOwner] : [],
      body: `A lead was moved to you because ${prevName} did not make first contact in time. Please contact them now.`,
      occasion: lead.slaDueAt!.getTime(),
      at: now,
    });
    await this.audit.record({
      action: "UPDATE",
      entity: "lead",
      entityId: lead.id,
      cityId: lead.cityId,
      before: { assigneeId: previousId, slaDueAt: lead.slaDueAt?.toISOString() ?? null },
      after: { assigneeId: decision.assigneeId, slaBreached: true, slaDueAt: decision.slaDueAt!.toISOString(), routing: "SLA_BREACH" },
    });
    return { result: "assigned", leadId: lead.id, assigneeId: decision.assigneeId, slaDueAt: decision.slaDueAt!, kind: decision.kind };
  }

  /** SLA_BREACH_ALERT to the city's managers, once per missed deadline. */
  private async alertManagers(tx: Tx, lead: LeadState, body: string, now: Date): Promise<void> {
    const recipients = await slaAlertRecipients(tx, lead.companyId, lead.cityId);
    await insertLeadMessages(tx, { kind: "SLA_BREACH_ALERT", lead, recipients, body, occasion: lead.slaDueAt!.getTime(), at: now });
  }

  /**
   * The timeline note naming the city manager(s). The record of what was sent is the `messages` table (SLA_BREACH_ALERT);
   * real SMS or email goes through the notifications queue in Phase 4.
   */
  private managerNote(rows: CandidateRow[], what: string): string {
    const managers = rows.filter((r) => r.role === "CITY_MANAGER").map((r) => r.name);
    return managers.length > 0 ? `${what} Notified: ${managers.join(", ")}.` : `${what} No city manager is set up for this city and service; an admin should be told.`;
  }

  private row(lead: LeadState, d: RouteDecision, previousAssigneeId: string | null, elapsedMs: number) {
    return {
      companyId: lead.companyId,
      cityId: lead.cityId,
      leadId: lead.id,
      assigneeId: d.assigneeId,
      kind: d.kind,
      rule: d.rule,
      ruleVersion: ROUTING_RULE_VERSION,
      explanation: d.explanation,
      candidates: d.candidates,
      previousAssigneeId,
      decidedInMs: elapsedMs,
      detail: { offHours: d.offHours, slaDueAt: d.slaDueAt?.toISOString() ?? null },
    };
  }
}
