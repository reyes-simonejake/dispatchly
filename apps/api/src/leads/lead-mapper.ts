import { InboxLead, LeadDetail, LeadEvent, type LeadSource, RoutingCandidate, RoutingDecision } from "@dispatchly/shared";
import { Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { computeSla } from "./sla.js";

/** Fields every inbox read selects. Never `include` a whole user: only names leave the API, never contact or pay data. */
export const LEAD_LIST_SELECT = {
  id: true,
  name: true,
  phone: true,
  email: true,
  cityId: true,
  serviceId: true,
  customerId: true,
  status: true,
  assigneeId: true,
  channel: true,
  utmCampaign: true,
  utmSource: true,
  utmMedium: true,
  utmTerm: true,
  utmContent: true,
  gclid: true,
  fbclid: true,
  landingPage: true,
  referrer: true,
  createdAt: true,
  slaDueAt: true,
  firstContactAt: true,
  slaBreachedAt: true,
  matchUnverified: true,
  assignee: { select: { name: true } },
  service: { select: { name: true } },
  city: { select: { name: true } },
  routing: { orderBy: { createdAt: "desc" }, take: 1, select: { explanation: true, assigneeId: true } },
} satisfies Prisma.LeadSelect;

export const MANAGER_ASSIGNED = "Assigned to you by a manager";

/** The routing log as STAFF may see it: automatic decisions only (RLS says the same; this is the API's own check). */
export const AUTOMATIC_DECISIONS = { kind: { not: "MANUAL" }, actorId: null } satisfies Prisma.LeadRoutingDecisionWhereInput;

/**
 * SEC-17. What every inbox read selects for this viewer. STAFF get the latest automatic decision that picked
 * somebody; a manager's decision, which carries their reason, is never read.
 */
export function leadSelectFor(role: string) {
  if (role !== "STAFF") return LEAD_LIST_SELECT;
  return { ...LEAD_LIST_SELECT, routing: { ...LEAD_LIST_SELECT.routing, where: { ...AUTOMATIC_DECISIONS, assigneeId: { not: null } } } } satisfies Prisma.LeadSelect;
}

/**
 * Pure (SEC-17). The explanation shown to the staff member who owns the lead: the automatic one only when it is
 * the decision that gave THEM the lead; otherwise a manager did, and nothing about the previous owner is shown.
 */
export function staffRoutingExplanation(assigneeId: string | null, latest: { assigneeId: string | null; explanation: string | null } | undefined): string | null {
  if (!assigneeId) return null;
  return latest?.assigneeId === assigneeId ? latest.explanation : MANAGER_ASSIGNED;
}

export type LeadListRow = Prisma.LeadGetPayload<{ select: typeof LEAD_LIST_SELECT }>;

/** Drops null/empty values: the contract's optional attribution fields are "absent", not null. */
function source(row: LeadListRow): LeadSource {
  const s: LeadSource = { channel: row.channel };
  const set = <K extends Exclude<keyof LeadSource, "channel">>(key: K, value: string | null) => {
    if (value) s[key] = value as LeadSource[K];
  };
  set("campaign", row.utmCampaign);
  set("gclid", row.gclid);
  set("fbclid", row.fbclid);
  set("utmSource", row.utmSource);
  set("utmMedium", row.utmMedium);
  set("utmTerm", row.utmTerm);
  set("utmContent", row.utmContent);
  set("landingPage", row.landingPage);
  set("referrer", row.referrer);
  return s;
}

/** Row to contract. Parsed through the schema so a drift between the two fails loudly in tests, not silently in the UI. */
export function toInboxLead(row: LeadListRow, now: Date, role = "ADMIN"): InboxLead {
  return InboxLead.parse({
    id: row.id,
    matchUnverified: row.matchUnverified,
    customerName: row.name,
    phone: row.phone,
    email: row.email,
    cityId: row.cityId,
    serviceId: row.serviceId,
    customerId: row.customerId,
    status: row.status,
    source: source(row),
    assigneeId: row.assigneeId,
    createdAt: row.createdAt.toISOString(),
    slaDueAt: row.slaDueAt?.toISOString() ?? null,
    firstReplyAt: row.firstContactAt?.toISOString() ?? null,
    assigneeName: row.assignee?.name ?? null,
    serviceName: row.service.name,
    cityName: row.city.name,
    sla: computeSla(row, now),
    routingExplanation: role === "STAFF" ? staffRoutingExplanation(row.assigneeId, row.routing[0]) : (row.routing[0]?.explanation ?? null),
  });
}

export interface DetailExtras {
  message: string | null;
  events: Array<{ id: string; kind: "ASSIGNED" | "REPLIED" | "STATUS" | "NOTE"; at: Date; text: string; actor: { name: string } | null }>;
  routing: Array<{
    id: string;
    kind: string;
    createdAt: Date;
    ruleVersion: number;
    rule: string;
    explanation: string | null;
    assigneeId: string | null;
    assignee: { name: string } | null;
    previousAssigneeId: string | null;
    previousAssignee: { name: string } | null;
    actor: { name: string } | null;
    reason: string | null;
    decidedInMs: number | null;
    candidates: unknown;
  }>;
}

const log = new Logger("LeadMapper");

/**
 * What a stored candidate may look like. Rows written before a contract change lack `openLeads`, `capacity` or
 * `weight`; those default to 0. Anything else wrong drops that one candidate. New writes stay strict
 * (`RoutingCandidate`); only the READ path is tolerant.
 */
const StoredCandidate = z.object({
  userId: RoutingCandidate.shape.userId,
  name: z.string().catch(""),
  eligible: z.boolean().catch(false),
  selected: z.boolean().catch(false),
  reasons: z.array(z.string()).catch([]),
  openLeads: z.number().int().min(0).catch(0),
  capacity: z.number().int().min(0).catch(0),
  weight: z.number().int().min(0).catch(0),
});

/** Pure. Stored candidates JSON to contract candidates, never throwing. Returns how many entries were dropped. */
export function normalizeCandidates(raw: unknown): { candidates: RoutingCandidate[]; dropped: number } {
  if (!Array.isArray(raw)) return { candidates: [], dropped: raw == null ? 0 : 1 };
  const out: RoutingCandidate[] = [];
  let dropped = 0;
  for (const item of raw.slice(0, 200)) {
    const c = StoredCandidate.safeParse(item);
    if (!c.success) {
      dropped++;
      continue;
    }
    out.push({ ...c.data, reasons: c.data.reasons.slice(0, 10).map((r) => r.slice(0, 200)) });
  }
  return { candidates: out, dropped };
}

export function toLeadDetail(row: LeadListRow, extras: DetailExtras, now: Date, role = "ADMIN"): LeadDetail {
  const routing: RoutingDecision[] = [];
  for (const d of extras.routing) {
    const { candidates, dropped } = normalizeCandidates(d.candidates);
    const parsed = RoutingDecision.safeParse({
      id: d.id,
      kind: d.kind,
      at: d.createdAt.toISOString(),
      ruleVersion: d.ruleVersion,
      rule: d.rule,
      explanation: d.explanation,
      assigneeId: d.assigneeId,
      assigneeName: d.assignee?.name ?? null,
      previousAssigneeId: d.previousAssigneeId,
      previousAssigneeName: d.previousAssignee?.name ?? null,
      actorName: d.actor?.name ?? null,
      reason: d.reason,
      decidedInMs: d.decidedInMs,
      candidates,
    });
    // A bad stored row degrades the response (that entry is left out); it never fails it. Ids only in the log.
    if (parsed.success) routing.push(parsed.data);
    else log.warn(`routing decision ${d.id} of lead ${row.id} omitted: does not match the contract`);
    if (dropped > 0) log.warn(`routing decision ${d.id}: ${dropped} unreadable candidate(s) left out`);
  }
  const events: LeadEvent[] = [];
  for (const e of extras.events) {
    const parsed = LeadEvent.safeParse({ id: e.id, kind: e.kind, at: e.at.toISOString(), text: e.text, by: e.actor?.name ?? null });
    if (parsed.success) events.push(parsed.data);
    else log.warn(`event ${e.id} of lead ${row.id} omitted: does not match the contract`);
  }
  return LeadDetail.parse({ ...toInboxLead(row, now, role), message: extras.message, events, routing });
}
