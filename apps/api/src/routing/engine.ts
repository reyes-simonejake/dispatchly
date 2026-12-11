import { isOnShift, nextShiftStart, parseWorkingHours, localParts, type WorkingHours } from "./working-hours.js";

/**
 * Lead routing as PURE functions: no database, no clock, no randomness. The caller loads the candidates
 * (`app_routing_candidates`) and the clock; this file decides. The same input always gives the same decision.
 *
 * Rule chain (version 1): city (the candidate list is already limited to the lead's city and service) -> capacity
 * (open leads below the person's cap) -> working hours -> weighted round-robin among the eligible. Off-hours and
 * overflow have their own steps so every decision can be explained.
 */
export const ROUTING_RULE_VERSION = 1;

export type RoutingMode = "INITIAL" | "SLA_BREACH";
export type DecisionKind = "INITIAL" | "SLA_BREACH" | "CAPACITY" | "ESCALATED";

export interface RoutingCandidateInput {
  userId: string;
  name: string;
  role: "STAFF" | "CITY_MANAGER" | "ADMIN" | "SUBCONTRACTOR";
  leadCapacity: number;
  routingWeight: number;
  /** Raw `users.workingHours` JSON. */
  workingHours: unknown;
  openLeads: number;
  /** When the last routing decision named this person; null = never. Oldest first in round-robin. */
  lastAssignedAt: Date | null;
}

export interface RouteRequest {
  mode: RoutingMode;
  candidates: readonly RoutingCandidateInput[];
  /** The moment of the decision. */
  now: Date;
  /** IANA zone of the lead's city (working hours are wall-clock there). */
  timezone: string;
  /** Company first-contact SLA in minutes. */
  slaMinutes: number;
  /** When the SLA clock starts if the assignee is on shift: the lead's arrival (INITIAL) or `now` (SLA_BREACH). */
  slaClockStart: Date;
  /** Milliseconds from arrival to this decision, for the explanation. */
  elapsedMs: number;
  /** People who must not get it (the previous owner on an SLA breach). */
  excludeUserIds?: readonly string[];
}

export interface CandidateLog {
  userId: string;
  name: string;
  eligible: boolean;
  selected: boolean;
  reasons: string[];
  openLeads: number;
  capacity: number;
  weight: number;
}

export interface RouteDecision {
  kind: DecisionKind;
  /** Null only when nobody can take it (`ESCALATED`): the lead stays unassigned and the manager is told. */
  assigneeId: string | null;
  assigneeName: string | null;
  /** Short rule chain stored in `lead_routing_decisions.rule`. */
  rule: string;
  /** One sentence for the screen. */
  explanation: string;
  ruleVersion: number;
  candidates: CandidateLog[];
  /** When first contact is due. Null when there is no assignee. */
  slaDueAt: Date | null;
  /** The assignee is outside working hours; the SLA clock starts at their next shift. */
  offHours: boolean;
}

interface Scored {
  c: RoutingCandidateInput;
  hours: WorkingHours | null;
  excluded: boolean;
  atCapacity: boolean;
  noWeight: boolean;
  onShift: boolean;
  eligible: boolean;
}

const MAX_CANDIDATES = 200;

/** Pure. Capacity left for a person; 0 or less means full. A capacity of 0 takes no leads at all. */
export function headroom(c: Pick<RoutingCandidateInput, "leadCapacity" | "openLeads">): number {
  return c.leadCapacity - c.openLeads;
}

/**
 * Pure. Weighted round-robin priority: how long they have waited times their weight. A person never assigned
 * waits "forever" and goes first. Higher is picked first.
 */
export function waitScore(c: Pick<RoutingCandidateInput, "lastAssignedAt" | "routingWeight">, now: Date): number {
  if (c.lastAssignedAt === null) return Number.POSITIVE_INFINITY;
  return Math.max(0, now.getTime() - c.lastAssignedAt.getTime()) * c.routingWeight;
}

/** Pure. Total order used everywhere a winner is chosen: score, then weight, then user id. Never depends on input order. */
export function compareByTurn(a: RoutingCandidateInput, b: RoutingCandidateInput, now: Date): number {
  const sa = waitScore(a, now);
  const sb = waitScore(b, now);
  if (sa !== sb) return sa > sb ? -1 : 1;
  if (a.routingWeight !== b.routingWeight) return b.routingWeight - a.routingWeight;
  return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
}

function describeSkips(scored: Scored[], chosenId: string | null): string {
  const skipped = scored.filter((s) => s.c.userId !== chosenId && !s.eligible).slice(0, 3);
  if (skipped.length === 0) return "";
  const parts = skipped.map((s) => `${firstName(s.c.name)} (${primaryReason(s)})`);
  const more = scored.filter((s) => s.c.userId !== chosenId && !s.eligible).length - skipped.length;
  return ` Skipped: ${parts.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
}

const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

function primaryReason(s: Scored): string {
  if (s.excluded) return "previous owner";
  if (s.noWeight) return "not taking leads";
  if (s.atCapacity) return `at capacity ${s.c.openLeads} of ${s.c.leadCapacity}`;
  return "unavailable";
}

function secondsText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.round(s / 60)} min`;
}

const DAY_NAME: Record<string, string> = { sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday" };

/** Pure. "Saturday 8:00 AM": plain words for non-technical readers, in the city's own time zone. */
export function clock(at: Date, timezone: string): string {
  const p = localParts(at, timezone);
  const h24 = Math.floor(p.minutes / 60);
  const mm = String(p.minutes % 60).padStart(2, "0");
  return `${DAY_NAME[p.weekday] ?? p.weekday} ${h24 % 12 === 0 ? 12 : h24 % 12}:${mm} ${h24 < 12 ? "AM" : "PM"}`;
}

/**
 * Pure. Decides who gets a lead.
 *   1. Eligible = not excluded, weight above 0, and capacity left.
 *   2. Among eligible people ON SHIFT, weighted round-robin picks one.
 *   3. If everyone eligible is off shift, the one whose shift starts soonest gets it and the SLA clock starts then.
 *   4. If nobody is eligible, a city manager takes the overflow (least loaded for their cap), recorded as CAPACITY.
 *   5. If there is no manager either, nobody is assigned (ESCALATED) and the lead stays visible as unassigned.
 */
export function routeLead(req: RouteRequest): RouteDecision {
  const excluded = new Set(req.excludeUserIds ?? []);
  const scored: Scored[] = [...req.candidates]
    .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0))
    .slice(0, MAX_CANDIDATES)
    .map((c) => {
      const hours = parseWorkingHours(c.workingHours);
      const isExcluded = excluded.has(c.userId);
      const noWeight = c.routingWeight <= 0;
      const atCapacity = headroom(c) <= 0;
      return {
        c,
        hours,
        excluded: isExcluded,
        noWeight,
        atCapacity,
        onShift: isOnShift(hours, req.timezone, req.now),
        eligible: !isExcluded && !noWeight && !atCapacity,
      };
    });

  const eligible = scored.filter((s) => s.eligible);
  const onShift = eligible.filter((s) => s.onShift);
  const baseKind: DecisionKind = req.mode === "SLA_BREACH" ? "SLA_BREACH" : "INITIAL";
  const took = secondsText(req.elapsedMs);
  const slaMs = req.slaMinutes * 60_000;

  let chosen: Scored | null = null;
  let kind: DecisionKind = baseKind;
  let rule: string;
  let offHours = false;
  let slaStart = req.slaClockStart;
  let how: string;

  if (onShift.length > 0) {
    chosen = [...onShift].sort((a, b) => compareByTurn(a.c, b.c, req.now))[0]!;
    rule = onShift.length > 1 ? `city+service+capacity+round-robin(w=${chosen.c.routingWeight})` : "city+service+capacity";
    how =
      onShift.length > 1
        ? `Picked by weighted round-robin among ${onShift.length} available people (longest wait, weight ${chosen.c.routingWeight}).`
        : "The only available person for this city and service.";
  } else if (eligible.length > 0) {
    const withStart = eligible
      .map((s) => ({ s, start: nextShiftStart(s.hours, req.timezone, req.now) }))
      .filter((x): x is { s: Scored; start: Date } => x.start !== null)
      .sort((a, b) => a.start.getTime() - b.start.getTime() || compareByTurn(a.s.c, b.s.c, req.now));
    const first = withStart[0];
    if (first) {
      chosen = first.s;
      offHours = true;
      slaStart = first.start;
      rule = "city+service+capacity+off-hours";
      how = `Nobody is on shift, so it goes to the person who starts first (${clock(first.start, req.timezone)}); their ${req.slaMinutes}-minute response clock starts then.`;
    } else {
      // Eligible but with no working hours at all in the next week: fall through to the overflow rule.
      rule = "";
      how = "";
    }
  } else {
    rule = "";
    how = "";
  }

  if (!chosen) {
    const managers = scored
      .filter((s) => s.c.role === "CITY_MANAGER" && !s.excluded && !s.noWeight)
      .sort((a, b) => {
        const la = a.c.leadCapacity > 0 ? a.c.openLeads / a.c.leadCapacity : Number.POSITIVE_INFINITY;
        const lb = b.c.leadCapacity > 0 ? b.c.openLeads / b.c.leadCapacity : Number.POSITIVE_INFINITY;
        return la - lb || a.c.openLeads - b.c.openLeads || (a.c.userId < b.c.userId ? -1 : 1);
      });
    const manager = managers[0];
    if (manager) {
      chosen = manager;
      kind = req.mode === "SLA_BREACH" ? "SLA_BREACH" : "CAPACITY";
      rule = "city+service+capacity-overflow->manager";
      how = "Nobody had room, so the city manager took it.";
      offHours = !manager.onShift;
      if (offHours) slaStart = nextShiftStart(manager.hours, req.timezone, req.now) ?? req.slaClockStart;
    }
  }

  const log: CandidateLog[] = scored.map((s) => {
    const reasons: string[] = [];
    if (s.excluded) reasons.push("previous owner");
    if (s.noWeight) reasons.push("routing weight is 0");
    if (s.atCapacity) reasons.push(`at capacity (${s.c.openLeads} of ${s.c.leadCapacity} open leads)`);
    if (!s.onShift) reasons.push("off shift");
    if (chosen && s.c.userId === chosen.c.userId && kind === "CAPACITY") reasons.push("manager overflow");
    return {
      userId: s.c.userId,
      name: s.c.name,
      eligible: s.eligible,
      selected: chosen?.c.userId === s.c.userId,
      reasons,
      openLeads: s.c.openLeads,
      capacity: s.c.leadCapacity,
      weight: s.c.routingWeight,
    };
  });

  if (!chosen) {
    return {
      kind: "ESCALATED",
      assigneeId: null,
      assigneeName: null,
      rule: "city+service: nobody eligible",
      explanation:
        scored.length === 0
          ? "Nobody covers this city and service, so the lead is unassigned and needs a manager."
          : `Nobody could take it (${scored.length} checked, none with room or a manager to overflow to), so the lead is unassigned and needs a manager.`,
      ruleVersion: ROUTING_RULE_VERSION,
      candidates: log,
      slaDueAt: null,
      offHours: false,
    };
  }

  const dueAt = new Date(slaStart.getTime() + slaMs);
  const lead = req.mode === "SLA_BREACH" ? "Reassigned" : "Assigned";
  return {
    kind,
    assigneeId: chosen.c.userId,
    assigneeName: chosen.c.name,
    rule,
    explanation: `${lead} to ${firstName(chosen.c.name)} in ${took}. ${how}${describeSkips(scored, chosen.c.userId)}`.replace(/\s+/g, " ").trim(),
    ruleVersion: ROUTING_RULE_VERSION,
    candidates: log,
    slaDueAt: dueAt,
    offHours,
  };
}
