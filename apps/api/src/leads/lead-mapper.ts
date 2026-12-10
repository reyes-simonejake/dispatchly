import { InboxLead, LeadDetail, type LeadSource, RoutingDecision } from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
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
  assignee: { select: { name: true } },
  service: { select: { name: true } },
  city: { select: { name: true } },
  routing: { orderBy: { createdAt: "desc" }, take: 1, select: { explanation: true } },
} satisfies Prisma.LeadSelect;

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
export function toInboxLead(row: LeadListRow, now: Date): InboxLead {
  return InboxLead.parse({
    id: row.id,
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
    routingExplanation: row.routing[0]?.explanation ?? null,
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

export function toLeadDetail(row: LeadListRow, extras: DetailExtras, now: Date): LeadDetail {
  return LeadDetail.parse({
    ...toInboxLead(row, now),
    message: extras.message,
    events: extras.events.map((e) => ({ id: e.id, kind: e.kind, at: e.at.toISOString(), text: e.text, by: e.actor?.name ?? null })),
    routing: extras.routing.map((d) =>
      RoutingDecision.parse({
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
        candidates: Array.isArray(d.candidates) ? d.candidates : [],
      }),
    ),
  });
}
