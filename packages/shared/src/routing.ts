import { z } from "zod";
import { IsoDateTime, Uuid } from "./common.js";

/** Owner: backend. DB enum "RoutingDecisionKind". */
export const RoutingDecisionKind = z.enum(["INITIAL", "SLA_BREACH", "MANUAL", "CAPACITY", "ESCALATED"]);
export type RoutingDecisionKind = z.infer<typeof RoutingDecisionKind>;

/** Owner: backend. One person the router looked at, and why they were or were not picked. */
export const RoutingCandidate = z.object({
  userId: Uuid,
  name: z.string(),
  eligible: z.boolean(),
  selected: z.boolean(),
  /** Plain-language reasons, e.g. "at capacity (10 of 10 open leads)", "off shift", "previous owner". */
  reasons: z.array(z.string().max(200)).max(10),
  openLeads: z.number().int().min(0),
  capacity: z.number().int().min(0),
  weight: z.number().int().min(0),
});
export type RoutingCandidate = z.infer<typeof RoutingCandidate>;

/**
 * Owner: backend. One entry of a lead's routing log, oldest first. Append-only in the database.
 * `explanation` is one sentence for the UI. `rule` is the short chain, e.g. "city+service+capacity+round-robin".
 */
export const RoutingDecision = z.object({
  id: Uuid,
  kind: RoutingDecisionKind,
  at: IsoDateTime,
  ruleVersion: z.number().int().min(1),
  rule: z.string(),
  explanation: z.string().nullable(),
  assigneeId: Uuid.nullable(),
  assigneeName: z.string().nullable(),
  previousAssigneeId: Uuid.nullable(),
  previousAssigneeName: z.string().nullable(),
  /** Display name of the human who overrode (MANUAL) or null for the system. */
  actorName: z.string().nullable(),
  reason: z.string().nullable(),
  decidedInMs: z.number().int().min(0).nullable(),
  candidates: z.array(RoutingCandidate).max(200),
});
export type RoutingDecision = z.infer<typeof RoutingDecision>;
