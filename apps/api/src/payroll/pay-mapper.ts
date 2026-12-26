import {
  CommissionTier,
  type CommissionRule,
  type PayLine,
  type PayRunSummary,
  type PayRunWarning,
  type PayStatementDetail,
  type PayStatementSummary,
} from "@dispatchly/shared";
import type { CommissionRule as RuleRow, PayRun as RunRow, PayStatement as StatementRow, Prisma } from "@prisma/client";
import { z } from "zod";
import type { Principal } from "../auth/principal.js";

/** Pure mapping of the pay tables to the contract (docs/PAYROLL.md). No sum is worked out here: the database computed every amount. */

const iso = (d: Date | null) => (d ? d.toISOString() : null);
/** A `date` column comes back as midnight UTC. */
const day = (d: Date) => d.toISOString().slice(0, 10);

export function toCommissionRule(r: RuleRow): CommissionRule {
  return {
    id: r.id,
    serviceId: r.serviceId,
    role: r.role,
    kind: r.kind,
    rateBps: r.rateBps,
    flatMinor: r.flatMinor,
    tiers: r.tiers === null ? null : z.array(CommissionTier).parse(r.tiers),
    effectiveFrom: r.effectiveFrom.toISOString(),
    effectiveTo: iso(r.effectiveTo),
    used: r.usedAt !== null,
  };
}

/** The person behind a statement. Loaded apart from it: RLS hides a user who has left the manager's cities, and their pay stays readable. */
export interface PayPerson {
  name: string;
  role: string;
}
const nameOf = (p: PayPerson | undefined) => p?.name ?? "Former team member";

/**
 * Pure. The same rule as `pay_statement_gate` in the database: never your own, and a manager's pay is only for an ADMIN (P7), whether they
 * were a manager when it was earned or are one now. One gap: someone who is now a manager in another city only is hidden from this manager by
 * RLS, so this says true; the database still refuses.
 */
export function canActOnStatement(principal: Pick<Principal, "userId" | "role">, statement: { userId: string; role: string }, person: PayPerson | undefined): boolean {
  if (statement.userId === principal.userId) return false;
  if (principal.role === "ADMIN") return true;
  return principal.role === "CITY_MANAGER" && statement.role !== "CITY_MANAGER" && person?.role !== "CITY_MANAGER";
}

export function toStatementSummary(s: StatementRow, person: PayPerson | undefined, jobCount: number, principal: Principal): PayStatementSummary {
  return {
    id: s.id,
    payRunId: s.payRunId,
    number: s.number,
    userId: s.userId,
    userName: nameOf(person),
    role: s.role,
    status: s.status,
    jobCount,
    netMinor: s.netMinor,
    payoutMinor: s.payoutMinor,
    missingAmountCount: s.missingAmountCount,
    canAct: canActOnStatement(principal, s, person),
  };
}

export function toRunSummary(r: RunRow, statementCount: number, payoutMinor: number): PayRunSummary {
  return {
    id: r.id,
    cityId: r.cityId,
    currency: "PHP",
    periodStart: day(r.periodStart),
    periodEnd: day(r.periodEnd),
    status: r.status,
    statementCount,
    payoutMinor,
    calculatedAt: r.calculatedAt.toISOString(),
  };
}

export function toWarning(w: { kind: PayRunWarning["kind"]; jobId: string; userId: string | null; job: { reference: string } }): PayRunWarning {
  return { kind: w.kind, jobId: w.jobId, jobReference: w.job.reference, userId: w.userId };
}

export const STATEMENT_INCLUDE = {
  payRun: true,
  approvedBy: { select: { name: true } },
  lines: {
    // by the day the job was finished; lines without a job (adjustments, brought forward) come last
    orderBy: [{ job: { completedAt: "asc" } }, { createdAt: "asc" }, { id: "asc" }],
    include: {
      job: { select: { reference: true, completedAt: true, service: { select: { name: true } } } },
      earning: { select: { ruleId: true, baseMinor: true, jobCommissionMinor: true, shareMinor: true, sharedBy: true } },
      createdBy: { select: { name: true } },
    },
  },
} satisfies Prisma.PayStatementInclude;
export type StatementDetailRow = Prisma.PayStatementGetPayload<{ include: typeof STATEMENT_INCLUDE }>;

function toLine(l: StatementDetailRow["lines"][number]): PayLine {
  return {
    id: l.id,
    kind: l.kind,
    amountMinor: l.amountMinor,
    jobId: l.jobId,
    jobReference: l.job?.reference ?? null,
    serviceName: l.job?.service.name ?? null,
    completedAt: iso(l.job?.completedAt ?? null),
    refundId: l.refundId,
    // RLS hides a manager's own earning rows, so their own lines have no basis
    basis: l.earning,
    reason: l.reason,
    createdByName: l.createdBy?.name ?? null,
  };
}

export function toStatementDetail(s: StatementDetailRow, person: PayPerson | undefined, principal: Principal): PayStatementDetail {
  const jobs = new Set(s.lines.flatMap((l) => (l.jobId ? [l.jobId] : [])));
  return {
    ...toStatementSummary(s, person, jobs.size, principal),
    cityId: s.cityId,
    currency: "PHP",
    periodStart: day(s.payRun.periodStart),
    periodEnd: day(s.payRun.periodEnd),
    lines: s.lines.map(toLine),
    approvedAt: iso(s.approvedAt),
    approvedByName: s.approvedBy?.name ?? null,
    paidAt: iso(s.paidAt),
  };
}
