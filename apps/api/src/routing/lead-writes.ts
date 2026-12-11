import type { LeadEventKind } from "@dispatchly/shared";
import { Prisma } from "@prisma/client";
import type { Tx } from "../db/db-context.service.js";
import type { CandidateLog, DecisionKind } from "./engine.js";

export interface DecisionRow {
  companyId: string;
  cityId: string;
  leadId: string;
  assigneeId: string | null;
  kind: DecisionKind | "MANUAL";
  rule: string;
  ruleVersion: number;
  explanation: string;
  candidates: CandidateLog[];
  previousAssigneeId: string | null;
  decidedInMs: number | null;
  actorId?: string | null;
  reason?: string | null;
  detail?: Prisma.InputJsonValue;
}

/** `lead_routing_decisions.decidedInMs` is a Postgres INT4. */
export const INT4_MAX = 2_147_483_647;

/**
 * Pure. How long a lead waited, in a value the INT4 column can hold. A lead older than about 24.8 days (an outage,
 * or the seeded demo leads) would otherwise overflow, Prisma would throw and the lead could never be routed.
 * Capped at the column maximum: past it the exact figure stops mattering (the timeline shows the real dates).
 */
export function clampDecidedInMs(ms: number | null): number | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  return Math.min(INT4_MAX, Math.max(0, Math.round(ms)));
}

/** Appends one row to the routing log (append-only in the database). Returns its id. */
export async function insertDecision(tx: Tx, row: DecisionRow): Promise<string> {
  const created = await tx.leadRoutingDecision.create({
    data: {
      companyId: row.companyId,
      cityId: row.cityId,
      leadId: row.leadId,
      assigneeId: row.assigneeId,
      kind: row.kind,
      rule: row.rule,
      ruleVersion: row.ruleVersion,
      explanation: row.explanation.slice(0, 2000),
      candidates: row.candidates as unknown as Prisma.InputJsonValue,
      previousAssigneeId: row.previousAssigneeId,
      decidedInMs: clampDecidedInMs(row.decidedInMs),
      actorId: row.actorId ?? null,
      reason: row.reason ?? null,
      detail: row.detail ?? Prisma.DbNull,
    },
    select: { id: true },
  });
  return created.id;
}

/** Appends a timeline entry on a lead. `actorId` null = the system. The database checks city and actor. */
export async function insertLeadEvent(
  tx: Tx,
  e: { companyId: string; cityId: string; leadId: string; kind: LeadEventKind; text: string; actorId?: string | null; at?: Date },
): Promise<void> {
  await tx.leadEvent.create({
    data: { companyId: e.companyId, cityId: e.cityId, leadId: e.leadId, kind: e.kind, text: e.text.slice(0, 4000), actorId: e.actorId ?? null, ...(e.at ? { at: e.at } : {}) },
    select: { id: true },
  });
}

export interface CandidateRow {
  userId: string;
  name: string;
  role: "STAFF" | "CITY_MANAGER" | "ADMIN" | "SUBCONTRACTOR";
  leadCapacity: number;
  routingWeight: number;
  workingHours: unknown;
  openLeads: number;
  lastAssignedAt: Date | null;
}

/** People who could take a lead in this city for this service, with their load (db function `app_routing_candidates`). */
export async function loadCandidates(tx: Tx, cityId: string, serviceId: string): Promise<CandidateRow[]> {
  return tx.$queryRaw<CandidateRow[]>`
    SELECT "userId", "name", "role", "leadCapacity", "routingWeight", "workingHours", "openLeads", "lastAssignedAt"
    FROM app_routing_candidates(${cityId}::uuid, ${serviceId}::uuid)`;
}

/** Serialises routing per city so two simultaneous leads cannot both fill the last open slot. Released at commit. */
export async function lockCityRouting(tx: Tx, cityId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`route:${cityId}`}, 0))`;
}
