import { Injectable, Logger } from "@nestjs/common";
import {
  type AddCustomerNoteInput,
  type CreateCustomerInput,
  Customer,
  type CustomerAddress,
  type CustomerDetail,
  type CustomerListQuery,
  CustomerNote,
  type FindOrCreateCustomerResult,
  type MergeCustomersInput,
  MergeCustomersResult,
  type Paged,
  type TimelineItem,
} from "@dispatchly/shared";
import { CustomerDetail as CustomerDetailSchema } from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";
import { extractSqlState } from "../common/db-errors.js";
import { tooManyRequests } from "../common/rate-limit.guard.js";
import { RateLimitService, type SharedLimiter } from "../ratelimit/rate-limit.service.js";
import { ProblemException } from "../common/problem-details.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import {
  pageTimeline,
  timelineFromBooking,
  timelineFromInvoice,
  timelineFromJob,
  timelineFromLead,
  timelineFromLeadEvent,
  timelineFromNote,
  timelineFromQuote,
} from "./timeline.js";
import { AUTOMATIC_DECISIONS } from "../leads/lead-mapper.js";
import { isIntakeEcho } from "../leads/intake-echo.js";
import { staffMaySeeEvent } from "../leads/staff-events.js";
import { siteVisibleJobWhere } from "../jobs/site-window.js";

const notFound = () => new ProblemException({ type: "about:blank", title: "Not Found", status: 404, detail: "The customer does not exist or you cannot access it.", code: "not_found" });

/** SEC-21: refused creates one manager may cause per hour before `POST /customers` closes for them. */
export const REFUSED_CREATE_LIMIT = 5;

/**
 * SEC-21. The one answer when the database will not create or show the contact. It must not say why: a manager is
 * not told that the person is a customer in a city they cannot see.
 */
const notAdded = () => new ProblemException({ type: "about:blank", title: "Forbidden", status: 403, detail: "This customer could not be added. Ask an administrator.", code: "customer_not_added" });

/** How many rows each source contributes to a timeline (newest first). */
export const TIMELINE_PER_SOURCE = 100;
const OPEN_LEAD_STATUSES = ["NEW", "ASSIGNED", "CONTACTED", "QUOTED"] as const;

const CUSTOMER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  cityId: true,
  tags: true,
  createdAt: true,
  firstTouchAt: true,
  firstTouchLeadId: true,
  firstTouchChannel: true,
  firstTouchCampaignId: true,
  firstTouchUtmSource: true,
  firstTouchUtmMedium: true,
  firstTouchUtmCampaign: true,
  firstTouchLandingPage: true,
  firstTouchReferrer: true,
} satisfies Prisma.CustomerSelect;
type CustomerRow = Prisma.CustomerGetPayload<{ select: typeof CUSTOMER_SELECT }>;

interface Stats {
  jobsCount: number;
  lifetimeValueMinor: number;
  lastJobAt: Date | null;
}

/** Pure. Turns user text into a safe `contains` filter set: name, email, phone as typed, and phone digits for normalised matching. */
export function customerSearchWhere(q: string): Prisma.CustomerWhereInput {
  const digits = q.replace(/\D/g, "");
  const or: Prisma.CustomerWhereInput[] = [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }];
  if (digits.length >= 4) or.push({ phoneNorm: { contains: digits.startsWith("0") ? digits.slice(1) : digits } });
  return { OR: or };
}

/**
 * Pure (SEC-17, SEC-40). STAFF reach a customer only through a lead assigned to them (any status, any age, as in the database) or a job
 * they are on whose SEC-32 site window is open at `now` (`siteVisibleJobWhere`, the same rule and constants as the crew routes). Others
 * are narrowed by city through RLS alone. RLS repeats the staff rule (`app_staff_customer_ids()`); the API never relies on it alone.
 */
export function customerScopeWhere(principal: Pick<Principal, "role" | "userId">, now: Date = new Date()): Prisma.CustomerWhereInput {
  if (principal.role !== "STAFF") return {};
  return {
    OR: [
      { leads: { some: { assigneeId: principal.userId, deletedAt: null } } },
      { jobs: { some: { deletedAt: null, assignments: { some: { userId: principal.userId } }, ...siteVisibleJobWhere(now) } } },
    ],
  };
}

/** Pure (SEC-17). The merge note ends with the manager's reason; STAFF get the note without it. */
export function noteBodyFor(role: string, body: string): string {
  return role === "STAFF" ? body.replace(/^(Merged duplicate customer ".*?"\.) Reason: [\s\S]*$/, "$1") : body;
}

@Injectable()
export class CustomersService {
  private readonly log = new Logger(CustomersService.name);
  private readonly refusedCreates: SharedLimiter;

  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
    limits: RateLimitService,
  ) {
    this.refusedCreates = limits.limiter("customers:refused-create", REFUSED_CREATE_LIMIT, 60 * 60);
  }

  async list(query: CustomerListQuery, principal: Principal): Promise<Paged<Customer>> {
    const and: Prisma.CustomerWhereInput[] = [{ deletedAt: null, mergedIntoId: null }, customerScopeWhere(principal)];
    if (query.cityId) and.push({ cityId: query.cityId });
    if (query.tag) and.push({ tags: { has: query.tag } });
    if (query.q) and.push(customerSearchWhere(query.q));
    const where: Prisma.CustomerWhereInput = { AND: and };
    const tx = this.db.tx;
    const [rows, total] = await Promise.all([
      tx.customer.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize, select: CUSTOMER_SELECT }),
      tx.customer.count({ where }),
    ]);
    const stats = await this.stats(tx, rows.map((r) => r.id));
    return { items: rows.map((r) => this.toCustomer(r, stats.get(r.id))), total };
  }

  async get(id: string, principal: Principal): Promise<CustomerDetail> {
    const tx = this.db.tx;
    const row = await tx.customer.findFirst({ where: { id, deletedAt: null, mergedIntoId: null, AND: customerScopeWhere(principal) }, select: CUSTOMER_SELECT });
    const ownLead = principal.role === "STAFF" ? { assigneeId: principal.userId } : {};
    if (!row) throw notFound();
    const [stats, notes, openLeads] = await Promise.all([
      this.stats(tx, [id]),
      tx.customerNote.findMany({ where: { customerId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100, select: { id: true, body: true, createdAt: true, author: { select: { name: true } } } }),
      tx.lead.findMany({ where: { customerId: id, deletedAt: null, ...ownLead, status: { in: [...OPEN_LEAD_STATUSES] } }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true } }),
    ]);
    const base = this.toCustomer(row, stats.get(id));
    return CustomerDetailSchema.parse({
      ...base,
      notes: notes.map((n) => ({ id: n.id, body: noteBodyFor(principal.role, n.body), at: n.createdAt.toISOString(), by: n.author?.name ?? "System" })),
      firstTouch: row.firstTouchAt
        ? {
            at: row.firstTouchAt.toISOString(),
            leadId: row.firstTouchLeadId,
            channel: row.firstTouchChannel,
            campaignId: row.firstTouchCampaignId,
            utmSource: row.firstTouchUtmSource,
            utmMedium: row.firstTouchUtmMedium,
            utmCampaign: row.firstTouchUtmCampaign,
            landingPage: row.firstTouchLandingPage,
            referrer: row.firstTouchReferrer,
          }
        : null,
      openLeadIds: openLeads.map((l) => l.id),
    });
  }

  /** The customer's saved addresses, newest first. Managers and admins only (SEC-39, role guard on the route); same customer scope as `get`. */
  async addresses(id: string, principal: Principal): Promise<CustomerAddress[]> {
    const tx = this.db.tx;
    const exists = await tx.customer.findFirst({ where: { id, deletedAt: null, mergedIntoId: null, AND: customerScopeWhere(principal) }, select: { id: true } });
    if (!exists) throw notFound();
    const rows = await tx.address.findMany({
      where: { customerId: id, deletedAt: null },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      select: { id: true, cityId: true, label: true, line1: true, line2: true, postcode: true, contactName: true, accessNotes: true, latitude: true, longitude: true },
    });
    return rows;
  }

  /** Newest first: leads, lead events, notes, quotes, bookings, jobs and invoices of this customer. RLS decides what the caller may see of each. */
  async timeline(id: string, page: number, pageSize: number, principal: Principal): Promise<Paged<TimelineItem>> {
    const tx = this.db.tx;
    const exists = await tx.customer.findFirst({ where: { id, deletedAt: null, mergedIntoId: null, AND: customerScopeWhere(principal) }, select: { id: true } });
    const staff = principal.role === "STAFF";
    const ownLead = staff ? { assigneeId: principal.userId } : {};
    // SEC-17: someone else's ASSIGNED entry carries the manager's reason.
    const visibleEvents = staff ? { OR: [{ kind: { not: "ASSIGNED" as const } }, { actorId: null }, { actorId: principal.userId }] } : {};
    if (!exists) throw notFound();
    const take = TIMELINE_PER_SOURCE;
    const newest = [{ createdAt: "desc" as const }, { id: "desc" as const }];
    const [ownDecisions, leads, events, notes, quotes, bookings, jobs, invoices] = await Promise.all([
      staff ? tx.leadRoutingDecision.findMany({ where: { lead: { customerId: id, ...ownLead }, assigneeId: principal.userId, ...AUTOMATIC_DECISIONS }, take: 500, select: { explanation: true } }) : [],
      tx.lead.findMany({ where: { customerId: id, deletedAt: null, ...ownLead }, orderBy: newest, take, select: { id: true, createdAt: true, channel: true, utmCampaign: true, service: { select: { name: true } } } }),
      tx.leadEvent.findMany({ where: { lead: { customerId: id, ...ownLead }, ...visibleEvents }, orderBy: [{ at: "desc" }, { id: "desc" }], take, select: { id: true, leadId: true, kind: true, at: true, text: true, actorId: true, actor: { select: { name: true } } } }),
      tx.customerNote.findMany({ where: { customerId: id }, orderBy: newest, take, select: { id: true, customerId: true, body: true, createdAt: true, author: { select: { name: true } } } }),
      tx.quote.findMany({ where: { customerId: id, deletedAt: null }, orderBy: newest, take, select: { id: true, status: true, createdAt: true, sentAt: true, acceptedAt: true } }),
      tx.booking.findMany({ where: { customerId: id, deletedAt: null }, orderBy: newest, take, select: { id: true, status: true, createdAt: true, startsAt: true } }),
      tx.job.findMany({ where: { customerId: id, deletedAt: null }, orderBy: newest, take, select: { id: true, reference: true, status: true, createdAt: true, startedAt: true, completedAt: true } }),
      tx.invoice.findMany({ where: { customerId: id, deletedAt: null }, orderBy: newest, take, select: { id: true, number: true, status: true, createdAt: true, issuedAt: true } }),
    ]);
    const own = new Set(ownDecisions.flatMap((d) => (d.explanation ? [d.explanation] : [])));
    return pageTimeline(
      [
        ...leads.map(timelineFromLead),
        ...events.filter((e) => !isIntakeEcho(e) && (!staff || staffMaySeeEvent(e, principal.userId, own))).map(timelineFromLeadEvent),
        ...notes.map((n) => timelineFromNote({ ...n, body: noteBodyFor(principal.role, n.body) })),
        ...quotes.map(timelineFromQuote),
        ...bookings.map(timelineFromBooking),
        ...jobs.map(timelineFromJob),
        ...invoices.map(timelineFromInvoice),
      ],
      page,
      pageSize,
    );
  }

  /**
   * Find by phone, then email, else create (`app_customer_find_or_create`). Never overwrites an existing customer.
   * Race-proof inside the database. When the database refuses, the answer is a 403 that gives no reason (SEC-21).
   */
  async findOrCreate(input: CreateCustomerInput): Promise<FindOrCreateCustomerResult> {
    const tx = this.db.tx;
    const userId = this.db.context.userId ?? "system";
    const refused = await this.refusedCreates.peek(userId);
    if (!refused.allowed) throw tooManyRequests(refused.retryAfterSec);
    const rows = await tx.$queryRaw<Array<{ customerId: string; cityId: string; created: boolean; matchedBy: string | null; otherMatchId: string | null }>>`
      SELECT * FROM app_customer_find_or_create(${this.db.context.companyId}::uuid, ${input.cityId}::uuid, ${input.name}, ${input.phone}, ${input.email ?? null}, now())`.catch(async (err: unknown) => {
      if (extractSqlState(err) !== "42501") throw err;
      await this.refusedCreates.hit(userId);
      // The request transaction is lost with the error, so this is a log line, not an audit row. Ids only.
      this.log.warn({ event: "customer_create_refused", userId, cityId: input.cityId });
      throw notAdded();
    });
    const r = rows[0];
    if (!r) throw notFound();
    const row = await tx.customer.findFirst({ where: { id: r.customerId }, select: CUSTOMER_SELECT });
    if (!row) throw notFound();
    if (r.created) {
      await this.audit.record({ action: "CREATE", entity: "customer", entityId: r.customerId, cityId: r.cityId, after: { cityId: r.cityId } });
    }
    const stats = await this.stats(tx, [r.customerId]);
    return {
      customer: this.toCustomer(row, stats.get(r.customerId)),
      created: r.created,
      matchedBy: r.matchedBy === "PHONE" || r.matchedBy === "EMAIL" ? r.matchedBy : null,
      possibleDuplicateId: r.otherMatchId,
    };
  }

  async addNote(id: string, input: AddCustomerNoteInput, principal: Principal): Promise<CustomerNote> {
    const tx = this.db.tx;
    const customer = await tx.customer.findFirst({ where: { id, deletedAt: null, mergedIntoId: null, AND: customerScopeWhere(principal) }, select: { id: true, companyId: true, cityId: true } });
    if (!customer) throw notFound();
    const note = await tx.customerNote.create({
      data: { companyId: customer.companyId, cityId: customer.cityId, customerId: customer.id, body: input.body, authorId: this.db.context.userId },
      select: { id: true, body: true, createdAt: true, author: { select: { name: true } } },
    });
    await this.audit.record({ action: "CREATE", entity: "customer_note", entityId: note.id, cityId: customer.cityId, after: { customerId: customer.id } });
    return CustomerNote.parse({ id: note.id, body: note.body, at: note.createdAt.toISOString(), by: note.author?.name ?? "System" });
  }

  /** Moves everything from the duplicate to the survivor in one database transaction (`app_merge_customers`). No undo. */
  async merge(input: MergeCustomersInput): Promise<MergeCustomersResult> {
    const tx = this.db.tx;
    // Out-of-scope or unknown ids are a 404 (RLS hides them), before the database function can answer 403.
    const visible = await tx.customer.count({ where: { id: { in: [input.survivorId, input.duplicateId] } } });
    if (visible !== 2) throw notFound();
    const rows = await tx.$queryRaw<Array<{ result: Record<string, unknown> }>>`
      SELECT app_merge_customers(${input.survivorId}::uuid, ${input.duplicateId}::uuid, ${input.reason ?? null}) AS result`;
    const r = rows[0]?.result;
    if (!r) throw notFound();
    const moved = {
      leads: Number(r.leads ?? 0),
      quotes: Number(r.quotes ?? 0),
      bookings: Number(r.bookings ?? 0),
      jobs: Number(r.jobs ?? 0),
      invoices: Number(r.invoices ?? 0),
      addresses: Number(r.addresses ?? 0),
      notes: Number(r.notes ?? 0),
    };
    await this.audit.record({
      action: "UPDATE",
      entity: "customer_merge",
      entityId: input.survivorId,
      before: { duplicateId: input.duplicateId },
      after: { survivorId: input.survivorId, moved },
      ...(input.reason ? { reason: input.reason } : {}),
    });
    return MergeCustomersResult.parse({ survivorId: input.survivorId, duplicateId: input.duplicateId, moved });
  }

  private async stats(tx: Tx, ids: string[]): Promise<Map<string, Stats>> {
    const out = new Map<string, Stats>(ids.map((i) => [i, { jobsCount: 0, lifetimeValueMinor: 0, lastJobAt: null }]));
    if (ids.length === 0) return out;
    const [jobs, invoices] = await Promise.all([
      tx.job.groupBy({ by: ["customerId"], where: { customerId: { in: ids }, deletedAt: null, status: { in: ["DONE", "PAID"] } }, _count: { _all: true }, _max: { completedAt: true } }),
      tx.invoice.groupBy({ by: ["customerId"], where: { customerId: { in: ids }, deletedAt: null, status: { not: "VOID" } }, _sum: { paidMinor: true } }),
    ]);
    for (const j of jobs) {
      const s = out.get(j.customerId);
      if (s) {
        s.jobsCount = j._count._all;
        s.lastJobAt = j._max.completedAt;
      }
    }
    for (const i of invoices) {
      const s = out.get(i.customerId);
      if (s) s.lifetimeValueMinor = Math.max(0, i._sum.paidMinor ?? 0);
    }
    return out;
  }

  private toCustomer(row: CustomerRow, stats: Stats | undefined): Customer {
    return Customer.parse({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      cityId: row.cityId,
      jobsCount: stats?.jobsCount ?? 0,
      lifetimeValueMinor: stats?.lifetimeValueMinor ?? 0,
      lastJobAt: stats?.lastJobAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      tags: row.tags,
    });
  }
}
