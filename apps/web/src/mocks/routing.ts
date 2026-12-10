/**
 * The demo's stand-in for the routing engine: city, then service, then room to take more, then least busy.
 * Produces the same RoutingDecision records the contract describes, so "why this person" works offline.
 */
import type { RoutingCandidate, RoutingDecision, RoutingDecisionKind } from "@dispatchly/shared";
import type { Lead, LeadEvent } from "@/api/types";
import type { MockDb } from "./fixtures";

export const CAPACITY = 10;
const isOpen = (l: Lead) => l.status === "NEW" || l.status === "ASSIGNED";
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export const nameOf = (db: MockDb, id: string | null) => (id === null ? null : (db.staff.find((s) => s.id === id)?.name ?? db.personas.find((p) => p.id === id)?.name ?? "Another team member"));
const serviceName = (db: MockDb, id: string) => db.services.find((s) => s.id === id)?.name ?? "Cleaning";
const cityName = (db: MockDb, id: string) => db.cities.find((c) => c.id === id)?.name ?? "that city";

/** Everyone in the lead's city who does that cleaning, least busy first. */
export function candidates(db: MockDb, lead: Pick<Lead, "cityId" | "serviceId" | "assigneeId">): RoutingCandidate[] {
  return db.staff
    .filter((s) => s.active && s.kind !== "CITY_MANAGER" && s.cityId === lead.cityId && s.serviceIds.includes(lead.serviceId))
    .map((s) => {
      const openLeads = db.leads.filter((l) => l.assigneeId === s.id && isOpen(l)).length;
      const eligible = openLeads < CAPACITY;
      return { userId: s.id, name: s.name, eligible, selected: s.id === lead.assigneeId, reasons: eligible ? [] : [`at capacity (${openLeads} of ${CAPACITY} open)`], openLeads, capacity: CAPACITY, weight: 1 };
    })
    .sort((a, b) => a.openLeads - b.openLeads || a.name.localeCompare(b.name));
}

const why = (db: MockDb, lead: Lead, who: string, open: number) =>
  `${who} covers ${serviceName(db, lead.serviceId).toLowerCase()} in ${cityName(db, lead.cityId)} and had room (${open} of ${CAPACITY} open inquiries).`;

function decision(db: MockDb, lead: Lead, kind: RoutingDecisionKind, at: string, explanation: string, extra: Partial<RoutingDecision> = {}): RoutingDecision {
  return {
    id: uid("rt"),
    kind,
    at,
    ruleVersion: 1,
    rule: "city+service+capacity+round-robin",
    explanation,
    assigneeId: lead.assigneeId,
    assigneeName: nameOf(db, lead.assigneeId),
    previousAssigneeId: null,
    previousAssigneeName: null,
    actorName: null,
    reason: null,
    decidedInMs: null,
    candidates: candidates(db, lead),
    ...extra,
  };
}

/** The stored log, or one written on the spot for the seeded inquiries. */
export function routingOf(db: MockDb, lead: Lead): RoutingDecision[] {
  const stored = db.routing?.[lead.id];
  if (stored) return stored;
  if (!lead.assigneeId) return [];
  const open = db.leads.filter((l) => l.assigneeId === lead.assigneeId && isOpen(l)).length;
  const name = nameOf(db, lead.assigneeId) ?? "They";
  return [decision(db, lead, "INITIAL", lead.createdAt, why(db, lead, name, open), { id: `rt-${lead.id}`, decidedInMs: 1200 })];
}

function push(db: MockDb, lead: Lead, entry: RoutingDecision, history: RoutingDecision[]) {
  db.routing = { ...db.routing, [lead.id]: [...history, entry] };
}

export function addEvent(lead: Lead, kind: LeadEvent["kind"], text: string, by: string | null) {
  lead.events = [...(lead.events ?? []), { id: uid("ev"), kind, at: new Date().toISOString(), text, by }];
}

/** First assignment of a new inquiry. Leaves it unassigned when nobody in the city has room. */
export function routeNew(db: MockDb, lead: Lead) {
  const pick = candidates(db, lead).find((c) => c.eligible);
  const now = new Date().toISOString();
  if (!pick) {
    push(db, lead, decision(db, lead, "CAPACITY", now, "Everyone in this city is full or doesn’t do this cleaning. A manager needs to assign it."), []);
    return;
  }
  lead.assigneeId = pick.userId;
  lead.status = "ASSIGNED";
  const explanation = why(db, lead, pick.name, pick.openLeads);
  push(db, lead, decision(db, lead, "INITIAL", now, explanation, { decidedInMs: 900 }), []);
  addEvent(lead, "ASSIGNED", `Given to ${pick.name} automatically`, null);
}

export function recordManual(db: MockDb, lead: Lead, assigneeId: string, reason: string, actorName: string) {
  const history = routingOf(db, lead);
  const previous = lead.assigneeId;
  const previousName = nameOf(db, previous);
  lead.assigneeId = assigneeId;
  if (lead.status === "NEW") lead.status = "ASSIGNED";
  const name = nameOf(db, assigneeId);
  const text = `${previousName ? `Moved from ${previousName} to ${name}` : `Assigned to ${name}`} by ${actorName}. Reason: ${reason}`;
  push(db, lead, decision(db, lead, "MANUAL", new Date().toISOString(), text, { previousAssigneeId: previous, previousAssigneeName: previousName, actorName, reason }), history);
  addEvent(lead, "ASSIGNED", text, actorName);
}

/**
 * The SLA timer for inquiries from the booking form (and ones fast-forwarded in practice mode): the reply time
 * ran out, so it goes to the next least busy person, or up to a manager. Seeded inquiries stay as they are.
 */
export function sweepSla(db: MockDb, now = Date.now()): boolean {
  let changed = false;
  for (const lead of db.leads) {
    if (!lead.watch || lead.status !== "ASSIGNED" || lead.firstReplyAt || Date.parse(lead.slaDueAt) > now) continue;
    const history = routingOf(db, lead);
    const previous = lead.assigneeId;
    const previousName = nameOf(db, previous) ?? "The assignee";
    const next = candidates(db, lead).find((c) => c.eligible && c.userId !== previous);
    const at = new Date(now).toISOString();
    const minutes = db.settings.leadSlaMinutes;
    lead.breachedAt = at;
    if (next) {
      lead.assigneeId = next.userId;
      lead.slaDueAt = new Date(now + minutes * 60_000).toISOString();
      const text = `Passed to ${next.name}: ${previousName} made no first contact within ${minutes} minutes.`;
      push(db, lead, decision(db, lead, "SLA_BREACH", at, text, { previousAssigneeId: previous, previousAssigneeName: previousName, reason: `No first contact within ${minutes} minutes` }), history);
      addEvent(lead, "ASSIGNED", `${text} The manager was told.`, null);
    } else {
      lead.watch = false;
      push(db, lead, decision(db, lead, "ESCALATED", at, `Nobody else can take it. The manager was told that ${previousName} has not replied.`), history);
      addEvent(lead, "NOTE", "Raised to the city manager: no first contact in time", null);
    }
    changed = true;
  }
  return changed;
}
