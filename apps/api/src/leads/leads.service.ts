import { Inject, Injectable, Logger } from "@nestjs/common";
import type { InboxLead, LeadDetail, LeadListQuery, Paged, ReassignLeadInput, RecordContactInput } from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";
import { ProblemException } from "../common/problem-details.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { insertLeadMessages } from "../messages/lead-notifications.js";
import { QUEUE_PORT, type QueuePort } from "../queue/queue.port.js";
import { type CandidateLog, ROUTING_RULE_VERSION } from "../routing/engine.js";
import { insertDecision, insertLeadEvent, loadCandidates, lockCityRouting } from "../routing/lead-writes.js";
import { AUTOMATIC_DECISIONS, type LeadListRow, leadSelectFor, toInboxLead, toLeadDetail } from "./lead-mapper.js";
import { slaWhere } from "./sla.js";
import { isIntakeEcho } from "./intake-echo.js";
import { staffMaySeeEvent } from "./staff-events.js";

const OPEN_STATUSES = ["NEW", "ASSIGNED", "CONTACTED", "QUOTED"] as const;

const problem = (status: number, title: string, code: string, detail: string) => new ProblemException({ type: "about:blank", title, status, detail, code });
const notFound = () => problem(404, "Not Found", "not_found", "The lead does not exist or you cannot access it.");

/**
 * Pure. The Prisma filter for the inbox. Staff are always narrowed to their own leads; managers and admins are
 * narrowed by city only through RLS and the filters they pass. Soft-deleted leads never appear.
 */
export function buildLeadWhere(query: LeadListQuery, principal: Pick<Principal, "role" | "userId">, now: Date): Prisma.LeadWhereInput {
  const and: Prisma.LeadWhereInput[] = [{ deletedAt: null }];
  if (principal.role === "STAFF") and.push({ assigneeId: principal.userId });
  if (query.status) and.push({ status: { in: query.status } });
  if (query.channel) and.push({ channel: { in: query.channel } });
  if (query.cityId) and.push({ cityId: query.cityId });
  if (query.serviceId) and.push({ serviceId: query.serviceId });
  if (query.assigneeId) and.push({ assigneeId: query.assigneeId });
  if (query.unassigned === true) and.push({ assigneeId: null });
  if (query.unassigned === false) and.push({ assigneeId: { not: null } });
  if (query.sla) and.push(slaWhere(query.sla, now));
  if (query.sort === "sla") and.push({ firstContactAt: null, status: { in: ["NEW", "ASSIGNED"] }, slaDueAt: { not: null } });
  if (query.createdFrom) and.push({ createdAt: { gte: new Date(query.createdFrom) } });
  if (query.createdTo) and.push({ createdAt: { lte: new Date(query.createdTo) } });
  if (query.q) {
    const q = query.q;
    and.push({ OR: [{ name: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }, { email: { contains: q, mode: "insensitive" } }] });
  }
  return { AND: and };
}

/** Pure. Sort order for the inbox. */
export function buildLeadOrder(sort: LeadListQuery["sort"]): Prisma.LeadOrderByWithRelationInput[] {
  return sort === "sla" ? [{ slaDueAt: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "desc" }];
}

@Injectable()
export class LeadsService {
  private readonly log = new Logger(LeadsService.name);

  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
    @Inject(QUEUE_PORT) private readonly queue: QueuePort,
  ) {}

  async list(query: LeadListQuery, principal: Principal, now: Date = new Date()): Promise<Paged<InboxLead>> {
    const where = buildLeadWhere(query, principal, now);
    const [rows, total] = await Promise.all([
      this.db.tx.lead.findMany({ where, orderBy: buildLeadOrder(query.sort), skip: (query.page - 1) * query.pageSize, take: query.pageSize, select: leadSelectFor(principal.role) }),
      this.db.tx.lead.count({ where }),
    ]);
    return { items: rows.map((r) => toInboxLead(r, now, principal.role)), total };
  }

  async get(id: string, principal: Principal, now: Date = new Date()): Promise<LeadDetail> {
    return this.detail(this.db.tx, id, principal, now);
  }

  /** Manager or admin moves a lead to a named person. Mandatory reason, logged as MANUAL, audited as OVERRIDE. */
  async reassign(id: string, input: ReassignLeadInput, principal: Principal, now: Date = new Date()): Promise<LeadDetail> {
    const tx = this.db.tx;
    const row = await this.loadScoped(tx, id, principal);
    await lockCityRouting(tx, row.cityId);
    const lead = await tx.lead.findFirst({ where: { id, deletedAt: null }, select: { id: true, companyId: true, cityId: true, serviceId: true, status: true, assigneeId: true, firstContactAt: true, createdAt: true } });
    if (!lead) throw notFound();
    if (!(OPEN_STATUSES as readonly string[]).includes(lead.status)) throw problem(409, "Conflict", "lead_closed", "This lead is already closed.");
    if (lead.assigneeId === input.assigneeId) throw problem(422, "Unprocessable Content", "same_assignee", "The lead already belongs to this person.");

    const target = await tx.user.findFirst({
      where: {
        id: input.assigneeId,
        active: true,
        deletedAt: null,
        role: { in: ["STAFF", "CITY_MANAGER"] },
        cities: { some: { cityId: lead.cityId } },
        services: { some: { serviceId: lead.serviceId } },
      },
      select: { id: true, name: true, email: true },
    });
    if (!target) throw problem(422, "Unprocessable Content", "assignee_not_eligible", "That person does not cover this city and service.");

    const [previous, actor, company, candidates] = await Promise.all([
      lead.assigneeId ? tx.user.findFirst({ where: { id: lead.assigneeId }, select: { name: true } }) : null,
      tx.user.findFirst({ where: { id: principal.userId }, select: { name: true } }),
      tx.company.findFirst({ where: { id: lead.companyId }, select: { leadSlaMinutes: true } }),
      loadCandidates(tx, lead.cityId, lead.serviceId),
    ]);
    const slaMinutes = company?.leadSlaMinutes ?? 15;
    const log: CandidateLog[] = candidates.map((c) => ({
      userId: c.userId,
      name: c.name,
      eligible: c.leadCapacity - Number(c.openLeads) > 0,
      selected: c.userId === target.id,
      reasons: c.userId === target.id ? ["chosen by a manager"] : [],
      openLeads: Number(c.openLeads),
      capacity: c.leadCapacity,
      weight: c.routingWeight,
    }));
    const prevName = previous?.name ?? null;
    const actorName = actor?.name ?? "a manager";
    const text = `${prevName ? `Moved from ${prevName} to ${target.name}` : `Assigned to ${target.name}`} by ${actorName}. Reason: ${input.reason}`;

    const decisionId = await insertDecision(tx, {
      companyId: lead.companyId,
      cityId: lead.cityId,
      leadId: lead.id,
      assigneeId: target.id,
      kind: "MANUAL",
      rule: "manual-override",
      ruleVersion: ROUTING_RULE_VERSION,
      explanation: text,
      candidates: log,
      previousAssigneeId: lead.assigneeId,
      decidedInMs: now.getTime() - lead.createdAt.getTime(),
      actorId: principal.userId,
      reason: input.reason,
    });
    // A new owner gets a fresh response window (unless someone already made first contact).
    const restartClock = lead.firstContactAt === null;
    const slaDueAt = new Date(now.getTime() + slaMinutes * 60_000);
    await tx.lead.update({
      where: { id: lead.id },
      data: { assigneeId: target.id, ...(lead.status === "NEW" ? { status: "ASSIGNED" as const } : {}), ...(restartClock ? { slaDueAt } : {}) },
      select: { id: true },
    });
    await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "ASSIGNED", text, actorId: principal.userId });
    await this.audit.record({
      action: "OVERRIDE",
      entity: "lead",
      entityId: lead.id,
      cityId: lead.cityId,
      before: { assigneeId: lead.assigneeId },
      after: { assigneeId: target.id },
      reason: input.reason,
    });
    await insertLeadMessages(tx, {
      kind: "LEAD_REASSIGNED",
      lead,
      recipients: [target],
      body: `${actorName} moved a lead to you.`,
      occasion: decisionId,
      actorId: principal.userId,
      at: now,
    });
    if (restartClock) {
      await this.queue.scheduleSlaCheck({ companyId: lead.companyId, leadId: lead.id, dueAt: slaDueAt }).catch((err: Error) => {
        this.log.warn(`could not queue the SLA check for lead ${lead.id}: ${err.name}`);
      });
    }
    return this.detail(tx, id, principal, now);
  }

  /** A manager confirms that an email-only match really is that customer (SEC-20). Idempotent. */
  async verifyMatch(id: string, principal: Principal, now: Date = new Date()): Promise<LeadDetail> {
    const tx = this.db.tx;
    const lead = await tx.lead.findFirst({ where: { id, deletedAt: null }, select: { companyId: true, cityId: true } });
    if (!lead) throw notFound();
    // Compare-and-set, so two managers at once write one timeline entry.
    const cleared = await tx.lead.updateMany({ where: { id, matchUnverified: true }, data: { matchUnverified: false } });
    if (cleared.count === 1) {
      const actor = await tx.user.findFirst({ where: { id: principal.userId }, select: { name: true } });
      await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: id, kind: "NOTE", text: `Identity confirmed by ${actor?.name ?? "a manager"}.`, actorId: principal.userId });
    }
    await this.audit.record({
      action: "UPDATE",
      entity: "lead",
      entityId: id,
      cityId: lead.cityId,
      ...(cleared.count === 1 ? { before: { matchUnverified: true }, after: { matchUnverified: false } } : { after: { matchAlreadyConfirmed: true } }),
    });
    return this.detail(tx, id, principal, now);
  }

  /** The assignee (or a manager) records first contact: stops the SLA clock. Idempotent: a second call changes nothing. */
  async recordContact(id: string, input: RecordContactInput, principal: Principal, now: Date = new Date()): Promise<LeadDetail> {
    const tx = this.db.tx;
    await this.loadScoped(tx, id, principal);
    const lead = await tx.lead.findFirst({ where: { id, deletedAt: null }, select: { id: true, companyId: true, cityId: true, status: true, assigneeId: true, firstContactAt: true, createdAt: true } });
    if (!lead) throw notFound();
    if (lead.firstContactAt === null) {
      if (!lead.assigneeId) throw problem(409, "Conflict", "lead_unassigned", "Assign the lead to someone before recording contact.");
      if (!(OPEN_STATUSES as readonly string[]).includes(lead.status)) throw problem(409, "Conflict", "lead_closed", "This lead is already closed.");
      const at = new Date(Math.max(now.getTime(), lead.createdAt.getTime()));
      await tx.lead.update({
        where: { id },
        data: { firstContactAt: at, ...(lead.status === "NEW" || lead.status === "ASSIGNED" ? { status: "CONTACTED" as const } : {}) },
        select: { id: true },
      });
      await insertLeadEvent(tx, { companyId: lead.companyId, cityId: lead.cityId, leadId: lead.id, kind: "REPLIED", text: input.note ?? "First contact made.", actorId: principal.userId });
      await this.audit.record({
        action: "UPDATE",
        entity: "lead",
        entityId: lead.id,
        cityId: lead.cityId,
        before: { status: lead.status, firstContactAt: null },
        after: { status: lead.status === "NEW" || lead.status === "ASSIGNED" ? "CONTACTED" : lead.status, firstContactAt: at.toISOString() },
      });
    } else {
      await this.audit.record({ action: "UPDATE", entity: "lead", entityId: lead.id, cityId: lead.cityId, after: { contactAlreadyRecorded: true } });
    }
    return this.detail(tx, id, principal, now);
  }

  /** A lead the caller may see: 404 when RLS hides it, or when a staff member does not own it. */
  private async loadScoped(tx: Tx, id: string, principal: Principal): Promise<{ cityId: string }> {
    const row = await tx.lead.findFirst({
      where: { id, deletedAt: null, ...(principal.role === "STAFF" ? { assigneeId: principal.userId } : {}) },
      select: { cityId: true },
    });
    if (!row) throw notFound();
    return row;
  }

  private async detail(tx: Tx, id: string, principal: Principal, now: Date): Promise<LeadDetail> {
    const row = await tx.lead.findFirst({
      where: { id, deletedAt: null, ...(principal.role === "STAFF" ? { assigneeId: principal.userId } : {}) },
      select: { ...leadSelectFor(principal.role), message: true },
    });
    if (!row) throw notFound();
    const staff = principal.role === "STAFF";
    // SEC-17: staff never read a manager's decision or another person's ASSIGNED entry (both carry the reason).
    const visibleEvents = staff ? { OR: [{ kind: { not: "ASSIGNED" as const } }, { actorId: null }, { actorId: principal.userId }] } : {};
    const [events, routing] = await Promise.all([
      tx.leadEvent.findMany({ where: { leadId: id, ...visibleEvents }, orderBy: [{ at: "asc" }, { id: "asc" }], take: 500, select: { id: true, kind: true, at: true, text: true, actorId: true, actor: { select: { name: true } } } }),
      tx.leadRoutingDecision.findMany({
        where: { leadId: id, ...(staff ? AUTOMATIC_DECISIONS : {}) },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 200,
        select: {
          id: true, kind: true, createdAt: true, ruleVersion: true, rule: true, explanation: true, assigneeId: true, previousAssigneeId: true,
          reason: true, decidedInMs: true, candidates: true,
          assignee: { select: { name: true } }, previousAssignee: { select: { name: true } }, actor: { select: { name: true } },
        },
      }),
    ]);
    const own = new Set(routing.filter((d) => d.assigneeId === principal.userId && d.explanation).map((d) => d.explanation as string));
    const shownEvents = events.filter((e) => !isIntakeEcho(e) && (!staff || staffMaySeeEvent(e, principal.userId, own)));
    const { message, ...listRow } = row;
    return toLeadDetail(listRow as LeadListRow, { message, events: shownEvents, routing }, now, principal.role);
  }
}
