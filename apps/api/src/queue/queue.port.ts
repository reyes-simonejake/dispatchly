import { Uuid } from "@dispatchly/shared";
import { z } from "zod";

/** The one queue for lead work. Job names below. */
export const LEAD_QUEUE = "lead-jobs";
export const ROUTE_LEAD = "route-lead";
export const SLA_CHECK = "sla-check";
export const SLA_SWEEP = "sla-sweep";

/** Job payloads carry ids only (never names, phones or emails): small, and nothing personal sits in Redis. */
export const RouteLeadData = z.object({ companyId: Uuid, leadId: Uuid });
export type RouteLeadData = z.infer<typeof RouteLeadData>;

export const SlaCheckData = z.object({ companyId: Uuid, leadId: Uuid, dueAtMs: z.number().int().positive() });
export type SlaCheckData = z.infer<typeof SlaCheckData>;

export const SlaSweepData = z.object({ companyId: Uuid });
export type SlaSweepData = z.infer<typeof SlaSweepData>;

/** How often each company's safety-net sweep runs. */
export const SWEEP_EVERY_MS = 60_000;

/** Pure. BullMQ custom job ids must not contain ":" or be all digits; ours are deterministic so a repeat add is a no-op. */
export const routeJobId = (leadId: string) => `route_${leadId}`;
export const slaJobId = (leadId: string, dueAtMs: number) => `sla_${leadId}_${dueAtMs}`;
export const sweepSchedulerId = (companyId: string) => `sweep_${companyId}`;

/** Pure. Milliseconds to wait before an SLA check for a deadline (0 when already past). */
export function slaDelayMs(dueAt: Date, now: Date): number {
  return Math.max(0, dueAt.getTime() - now.getTime());
}

/**
 * What the API needs from the job queue. The BullMQ adapter implements it; tests use a recording fake.
 * Every method either resolves after the job is durably in Redis, or rejects (callers decide whether that matters:
 * the lead is already saved, and the sweep is the safety net).
 */
export interface QueuePort {
  /** Route a freshly received lead as soon as a worker is free. */
  enqueueRoute(data: RouteLeadData): Promise<void>;
  /** Check at `dueAt` whether first contact happened; if not, reassign. */
  scheduleSlaCheck(data: { companyId: string; leadId: string; dueAt: Date }): Promise<void>;
  /** Make sure the repeating safety-net sweep exists for this company (idempotent). */
  ensureSweeper(companyId: string): Promise<void>;
}
export const QUEUE_PORT = Symbol("QUEUE_PORT");
