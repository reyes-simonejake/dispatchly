/**
 * The demo's payroll "database". Every amount comes from the shared functions the API and Postgres are tested against
 * (packages/shared/src/payroll.ts); this file only gathers the facts and keeps the records. Persisted in localStorage.
 */
import {
  chooseCommissionRule,
  commissionDueMinor,
  commissionForJobMinor,
  payLineDelta,
  payPeriodFor,
  splitCommission,
  statementTotals,
  type CommissionBasis,
  type CommissionRule,
  type CommissionRole,
  type PayLineKind,
  type PayRunDetail,
  type PayRunWarning,
  type PayStatementDetail,
  type PayStatementSummary,
  type PayStatus,
  type Role,
} from "@dispatchly/shared";
import type { Job, Persona } from "@/api/types";
import { addDays, localDay, momentFor, recentPeriods, termsOf } from "@/lib/pay-words";
import { getDb, save } from "./db";
import type { MockDb } from "./fixtures";
import { getP3, saveP3 } from "./phase3-data";
import { payments } from "./phase4b";

const KEY = "dispatchly.mock-p4c.v1";

export type MockRule = Omit<CommissionRule, "used"> & { used: boolean };
interface Facts {
  doneAt: string;
  crew: { userId: string; role: "STAFF" | "SUBCONTRACTOR"; isLead: boolean }[];
  managers: string[];
}
export interface MockRun {
  id: string;
  cityId: string;
  periodStart: string;
  periodEnd: string;
  calculatedAt: string;
}
export interface MockStatement {
  id: string;
  payRunId: string;
  userId: string;
  status: PayStatus;
  number: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  paidAt: string | null;
}
export interface MockLine {
  id: string;
  statementId: string;
  kind: PayLineKind;
  amountMinor: number;
  jobId: string | null;
  basis: CommissionBasis | null;
  reason: string | null;
  createdByName: string | null;
  /** BROUGHT_FORWARD: the statement whose remainder this is, so it is used once. */
  fromStatementId?: string;
}
export interface PayState {
  stamp: string;
  rules: MockRule[];
  /** The agreed amount per `jobId|userId`; missing = the person's standard rate. */
  payouts: Record<string, number | null>;
  standardRate: Record<string, number | null>;
  facts: Record<string, Facts>;
  earnings: Record<string, CommissionBasis>;
  runs: MockRun[];
  statements: MockStatement[];
  lines: MockLine[];
  keys: Record<string, { statementId: string; hash: string }>;
  nextNumber: number;
}

export class PayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const notFound = () => new PayError(404, "not_found", "We couldn’t find that. It may belong to another city or it may have been removed.");

let seq = 0;
export const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export const staffOf = (userId: string) => getDb().staff.find((s) => s.id === userId);
export const nameOf = (userId: string) => staffOf(userId)?.name ?? getDb().personas.find((p) => p.id === userId)?.name ?? "A team member";
export const roleOf = (userId: string): Role => staffOf(userId)?.kind ?? "STAFF";
const serviceName = (id: string) => getDb().services.find((s) => s.id === id)?.name ?? "Cleaning";
const jobOf = (id: string) => getDb().jobs.find((j) => j.id === id);
const isFinished = (j: Job) => j.status === "DONE" || j.status === "PAID";
const invoiceOf = (jobId: string) => getDb().invoices.find((i) => i.jobId === jobId && i.status !== "VOID" && i.status !== "DRAFT");
const crewIds = (job: Job) => [...new Set([job.assigneeId, ...(getP3().extraCrew[job.id] ?? [])].filter(Boolean))] as string[];
const key = (jobId: string, userId: string) => `${jobId}|${userId}`;
const periodEndInstant = (periodEnd: string) => Date.parse(`${addDays(periodEnd, 1)}T00:00:00+08:00`);

/** Freeze who and what the first time a job is seen finished (docs/PAYROLL.md 3.3). */
function factsFor(state: PayState, job: Job): Facts {
  return (state.facts[job.id] ??= {
    doneAt: getP3().events[job.id]?.find((e) => e.to === "DONE")?.at ?? job.endsAt,
    crew: crewIds(job).map((userId) => ({ userId, role: roleOf(userId) === "SUBCONTRACTOR" ? "SUBCONTRACTOR" : "STAFF", isLead: userId === job.assigneeId })),
    managers: getDb().staff.filter((s) => s.kind === "CITY_MANAGER" && s.active && s.cityId === job.cityId).map((s) => s.id),
  });
}

/** Commission is earned once the job's invoice is paid in full, and the sum is snapshotted then. */
function earn(state: PayState, job: Job, facts: Facts): void {
  const invoice = invoiceOf(job.id);
  if (!invoice || invoice.status !== "PAID") return;
  const baseMinor = invoice.subtotalMinor - invoice.discountMinor;
  const groups: [CommissionRole, { userId: string; isLead: boolean }[]][] = [
    ["STAFF", facts.crew.filter((c) => c.role === "STAFF")],
    ["CITY_MANAGER", facts.managers.map((userId) => ({ userId, isLead: false }))],
  ];
  for (const [role, people] of groups) {
    if (people.length === 0 || people.some((p) => state.earnings[key(job.id, p.userId)])) continue;
    const rule = chooseCommissionRule(state.rules, { serviceId: job.serviceId, role, completedAt: facts.doneAt });
    if (!rule) continue;
    const jobCommissionMinor = commissionForJobMinor(termsOf(rule), baseMinor);
    for (const share of splitCommission(jobCommissionMinor, people)) {
      state.earnings[key(job.id, share.userId)] = { ruleId: rule.id, baseMinor, jobCommissionMinor, shareMinor: share.amountMinor, sharedBy: people.length };
    }
    rule.used = true;
  }
}

const statusOf = (state: PayState, statementId: string) => state.statements.find((s) => s.id === statementId)?.status;
const approvedFor = (state: PayState, userId: string, jobId: string) =>
  state.lines.filter((l) => l.jobId === jobId && l.kind !== "ADJUSTMENT" && statusOf(state, l.statementId) !== "DRAFT" && state.statements.find((s) => s.id === l.statementId)?.userId === userId);

export const isLocked = (state: PayState, jobId: string, userId: string) => approvedFor(state, userId, jobId).length > 0;
export const agreedFor = (state: PayState, jobId: string, userId: string): number | null => state.payouts[key(jobId, userId)] ?? state.standardRate[userId] ?? null;

interface Due {
  userId: string;
  jobId: string;
  earner: "COMMISSION" | "SUBCONTRACTOR";
  dueMinor: number | null;
  basis: CommissionBasis | null;
  earnedAt: number;
}

/** What each person is owed for each of the city's jobs, as things stand now. `dueMinor: null` = no agreed amount. */
function dues(state: PayState, cityId: string): Due[] {
  const out: Due[] = [];
  for (const job of getDb().jobs) {
    if (job.cityId !== cityId) continue;
    const facts = isFinished(job) ? factsFor(state, job) : state.facts[job.id];
    if (!facts) continue;
    earn(state, job, facts);
    const invoice = invoiceOf(job.id);
    for (const userId of [...facts.crew.filter((c) => c.role === "STAFF").map((c) => c.userId), ...facts.managers]) {
      const basis = state.earnings[key(job.id, userId)];
      if (!basis) continue;
      const dueMinor = invoice ? commissionDueMinor(basis.shareMinor, invoice) : 0;
      out.push({ userId, jobId: job.id, earner: "COMMISSION", dueMinor, basis, earnedAt: Date.parse(invoice?.paidAt ?? invoice?.issuedAt ?? facts.doneAt) });
    }
    for (const userId of crewIds(job).filter((u) => roleOf(u) === "SUBCONTRACTOR")) {
      out.push({ userId, jobId: job.id, earner: "SUBCONTRACTOR", dueMinor: isFinished(job) ? agreedFor(state, job.id, userId) : 0, basis: null, earnedAt: Date.parse(facts.doneAt) });
    }
  }
  return out;
}

const linesOf = (state: PayState, statementId: string) => state.lines.filter((l) => l.statementId === statementId);
export const netOf = (state: PayState, statementId: string) => statementTotals(linesOf(state, statementId).map((l) => l.amountMinor));
const statementsOf = (state: PayState, runId: string) => state.statements.filter((s) => s.payRunId === runId);
export const runStatus = (state: PayState, runId: string): PayStatus => {
  const all = statementsOf(state, runId);
  if (all.length === 0 || all.some((s) => s.status === "DRAFT")) return "DRAFT";
  return all.every((s) => s.status === "PAID") ? "PAID" : "APPROVED";
};

/** Build or recalculate the draft for a city and half month. Adjustments stay; computed lines are replaced. */
export function buildRun(state: PayState, cityId: string, periodStart: string): { run: MockRun; created: boolean } {
  if (periodStart > localDay()) throw new PayError(422, "pay_period_invalid", "That pay period has not started yet.");
  const { periodEnd } = payPeriodFor(periodStart);
  let run = state.runs.find((r) => r.cityId === cityId && r.periodStart === periodStart);
  const other = state.runs.find((r) => r.cityId === cityId && r !== run && statementsOf(state, r.id).some((s) => s.status === "DRAFT"));
  if (other) throw new PayError(409, "pay_run_draft_exists", "This city already has a draft pay run. Approve it first.", { payRunId: other.id });
  const created = !run;
  if (!run) {
    run = { id: uid("run"), cityId, periodStart, periodEnd, calculatedAt: "" };
    state.runs.push(run);
  }
  run.calculatedAt = new Date().toISOString();
  const drafts = new Set(statementsOf(state, run.id).filter((s) => s.status === "DRAFT").map((s) => s.id));
  state.lines = state.lines.filter((l) => !drafts.has(l.statementId) || l.kind === "ADJUSTMENT");

  const statementFor = (userId: string): MockStatement | null => {
    let found = statementsOf(state, run.id).find((s) => s.userId === userId);
    if (found) return found.status === "DRAFT" ? found : null;
    found = { id: crypto.randomUUID(), payRunId: run.id, userId, status: "DRAFT", number: null, approvedAt: null, approvedByName: null, paidAt: null };
    state.statements.push(found);
    return found;
  };
  const touched = new Set<string>();
  for (const due of dues(state, cityId)) {
    if (due.dueMinor === null) continue;
    const approved = approvedFor(state, due.userId, due.jobId);
    if (approved.length === 0 && due.earnedAt >= periodEndInstant(periodEnd)) continue;
    const already = approved.reduce((sum, l) => sum + l.amountMinor, 0);
    const delta = payLineDelta(due.earner, due.dueMinor, Math.max(0, already));
    if (!delta) continue;
    const statement = statementFor(due.userId);
    if (!statement) continue;
    touched.add(due.userId);
    state.lines.push({ id: uid("line"), statementId: statement.id, ...delta, jobId: due.jobId, basis: due.basis, reason: null, createdByName: null });
  }
  // A remainder left by deductions larger than earnings is carried once, and only beside another line.
  for (const userId of touched) {
    const statement = statementsOf(state, run.id).find((s) => s.userId === userId && s.status === "DRAFT");
    const last = state.statements.filter((s) => s.userId === userId && s.status !== "DRAFT" && state.runs.find((r) => r.id === s.payRunId)?.cityId === cityId).at(-1);
    if (!statement || !last) continue;
    const { carryMinor } = netOf(state, last.id);
    if (carryMinor < 0 && !state.lines.some((l) => l.fromStatementId === last.id)) {
      state.lines.push({ id: uid("line"), statementId: statement.id, kind: "BROUGHT_FORWARD", amountMinor: carryMinor, jobId: null, basis: null, reason: null, createdByName: null, fromStatementId: last.id });
    }
  }
  state.statements = state.statements.filter((s) => s.payRunId !== run.id || s.status !== "DRAFT" || linesOf(state, s.id).length > 0);
  return { run, created };
}

function warningsOf(state: PayState, run: MockRun): PayRunWarning[] {
  const out: PayRunWarning[] = [];
  const end = periodEndInstant(run.periodEnd);
  const inPeriod = (iso: string) => localDay(iso) >= run.periodStart && localDay(iso) <= run.periodEnd;
  for (const job of getDb().jobs) {
    const facts = state.facts[job.id];
    if (job.cityId !== run.cityId || !facts || !isFinished(job) || Date.parse(facts.doneAt) >= end) continue;
    const add = (kind: PayRunWarning["kind"], userId: string | null) => out.push({ kind, jobId: job.id, jobReference: job.reference, userId });
    for (const userId of crewIds(job).filter((u) => roleOf(u) === "SUBCONTRACTOR")) {
      if (agreedFor(state, job.id, userId) === null) add("PAYOUT_AMOUNT_MISSING", userId);
    }
    if (!inPeriod(facts.doneAt)) continue;
    if (facts.crew.length === 0) add("NO_CREW", null);
    else if (facts.crew.some((c) => c.role === "STAFF") && !chooseCommissionRule(state.rules, { serviceId: job.serviceId, role: "STAFF", completedAt: facts.doneAt })) add("NO_RULE", null);
    for (const userId of crewIds(job)) if (facts.crew.length > 0 && !facts.crew.some((c) => c.userId === userId)) add("CREW_CHANGED", userId);
  }
  return out.slice(0, 500);
}

const missingFor = (state: PayState, run: MockRun, userId: string) => warningsOf(state, run).filter((w) => w.kind === "PAYOUT_AMOUNT_MISSING" && w.userId === userId).length;

/** Nobody acts on their own pay; a city manager never acts on a manager's (an owner does). */
export const canAct = (viewer: Persona, userId: string) => viewer.id !== userId && !(viewer.role === "CITY_MANAGER" && roleOf(userId) === "CITY_MANAGER");

export function summaryOf(state: PayState, st: MockStatement, viewer: Persona, run: MockRun): PayStatementSummary {
  const lines = linesOf(state, st.id);
  const totals = netOf(state, st.id);
  return {
    id: st.id,
    payRunId: st.payRunId,
    number: st.number,
    userId: st.userId,
    userName: nameOf(st.userId),
    role: roleOf(st.userId),
    status: st.status,
    jobCount: new Set(lines.flatMap((l) => (l.jobId ? [l.jobId] : []))).size,
    netMinor: totals.netMinor,
    payoutMinor: totals.payoutMinor,
    missingAmountCount: st.status === "DRAFT" ? missingFor(state, run, st.userId) : 0,
    canAct: canAct(viewer, st.userId),
  };
}

export function runSummaryOf(state: PayState, run: MockRun) {
  const all = statementsOf(state, run.id);
  return {
    id: run.id,
    cityId: run.cityId,
    currency: "PHP" as const,
    periodStart: run.periodStart,
    periodEnd: run.periodEnd,
    status: runStatus(state, run.id),
    statementCount: all.length,
    payoutMinor: all.reduce((sum, s) => sum + netOf(state, s.id).payoutMinor, 0),
    calculatedAt: run.calculatedAt,
  };
}

export function runDetailOf(state: PayState, run: MockRun, viewer: Persona): PayRunDetail {
  const statements = statementsOf(state, run.id)
    .map((s) => summaryOf(state, s, viewer, run))
    .sort((a, b) => a.userName.localeCompare(b.userName));
  return { ...runSummaryOf(state, run), statements, warnings: warningsOf(state, run) };
}

export function findStatement(state: PayState, id: string, cityId: string | null) {
  const statement = state.statements.find((s) => s.id === id);
  const run = state.runs.find((r) => r.id === statement?.payRunId);
  if (!statement || !run || (cityId !== null && run.cityId !== cityId)) throw notFound();
  return { statement, run };
}

export function detailOf(state: PayState, id: string, viewer: Persona): PayStatementDetail {
  const { statement, run } = findStatement(state, id, viewer.cityId);
  const lines = linesOf(state, id)
    .map((l) => {
      const job = l.jobId ? jobOf(l.jobId) : undefined;
      return {
        id: l.id,
        kind: l.kind,
        amountMinor: l.amountMinor,
        jobId: l.jobId,
        jobReference: job?.reference ?? null,
        serviceName: job ? serviceName(job.serviceId) : null,
        completedAt: job ? (state.facts[job.id]?.doneAt ?? job.endsAt) : null,
        refundId: null,
        // A manager's own lines carry no basis.
        basis: viewer.id === statement.userId ? null : l.basis,
        reason: l.reason,
        createdByName: l.createdByName,
      };
    })
    .sort((a, b) => (a.completedAt ?? "9").localeCompare(b.completedAt ?? "9"));
  return {
    ...summaryOf(state, statement, viewer, run),
    cityId: run.cityId,
    currency: "PHP",
    periodStart: run.periodStart,
    periodEnd: run.periodEnd,
    lines,
    approvedAt: statement.approvedAt,
    approvedByName: statement.approvedByName,
    paidAt: statement.paidAt,
  };
}

export function assertCanAct(viewer: Persona, userId: string): void {
  if (viewer.id === userId) throw new PayError(403, "pay_statement_own", "Nobody can change or approve their own pay.");
  if (!canAct(viewer, userId)) throw new PayError(403, "forbidden", "The owner handles managers’ pay.");
}

export function approve(state: PayState, id: string, viewer: Persona, expectedNetMinor: number): void {
  const { statement, run } = findStatement(state, id, viewer.cityId);
  assertCanAct(viewer, statement.userId);
  if (statement.status !== "DRAFT") throw new PayError(409, "pay_statement_invalid_transition", "This statement was already approved.");
  if (localDay() <= run.periodEnd) throw new PayError(422, "pay_period_invalid", "This pay period has not ended yet.");
  buildRun(state, run.cityId, run.periodStart);
  if (!state.statements.includes(statement) || netOf(state, id).netMinor !== expectedNetMinor) throw new PayError(409, "pay_run_changed", "The total changed. Check it again, then approve.");
  if (missingFor(state, run, statement.userId) > 0) throw new PayError(409, "payout_amount_missing", "A job has no agreed amount yet.");
  seal(state, statement, viewer.name, new Date().toISOString());
}

function seal(state: PayState, statement: MockStatement, by: string, at: string): void {
  statement.status = "APPROVED";
  statement.number = `PS-${String(state.nextNumber++).padStart(6, "0")}`;
  statement.approvedAt = at;
  statement.approvedByName = by;
}

export function setPayout(state: PayState, job: Job, userId: string, amount: number | null, viewer: Persona): void {
  if (viewer.id === userId) throw new PayError(403, "pay_statement_own", "Nobody can set their own amount.");
  if (isLocked(state, job.id, userId)) throw new PayError(409, "payout_locked", "This amount is on approved pay, so it can’t change.");
  state.payouts[key(job.id, userId)] = amount;
  // The city's draft follows at once.
  const draft = state.runs.find((r) => r.cityId === job.cityId && statementsOf(state, r.id).some((s) => s.status === "DRAFT"));
  if (draft) buildRun(state, draft.cityId, draft.periodStart);
}

// ───────────────────────────── the demo story ─────────────────────────────

const OWNER = "Ramil Bautista";

function seedRules(): MockRule[] {
  const from = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const start = from(-200);
  const rule = (id: string, patch: Partial<MockRule>): MockRule => ({
    id,
    serviceId: null,
    role: "STAFF",
    kind: "PERCENT",
    rateBps: null,
    flatMinor: null,
    tiers: null,
    effectiveFrom: start,
    effectiveTo: null,
    used: false,
    ...patch,
  });
  const nextMonth = momentFor(`${addDays(`${localDay().slice(0, 7)}-28`, 5).slice(0, 7)}-01`);
  return [
    rule("rule-regular", { serviceId: "svc-regular", rateBps: 1_000 }),
    rule("rule-deep", { serviceId: "svc-deep", rateBps: 1_200 }),
    rule("rule-tenancy", { serviceId: "svc-tenancy", kind: "FLAT", flatMinor: 90_000 }),
    rule("rule-office", { serviceId: "svc-office", rateBps: 850 }),
    rule("rule-window", { serviceId: "svc-window", rateBps: 900 }),
    rule("rule-managers", {
      role: "CITY_MANAGER",
      kind: "TIERED",
      tiers: [
        { fromMinor: 0, toMinor: 500_000, rateBps: 200 },
        { fromMinor: 500_000, toMinor: null, rateBps: 350 },
      ],
    }),
    // Carpet care has no rule yet, so its finished jobs are pointed out; this one starts next month.
    rule("rule-carpet", { serviceId: "svc-carpet", rateBps: 1_100, effectiveFrom: nextMonth }),
    rule("rule-deep-old", { serviceId: "svc-deep", rateBps: 1_000, effectiveFrom: from(-400), effectiveTo: start, used: true }),
  ];
}

/** Pay a finished run as history: approved and paid a few days after its period. */
function settle(state: PayState, cityId: string, periodStart: string, pay: boolean): void {
  const { run } = buildRun(state, cityId, periodStart);
  const when = (days: number) => new Date(Math.min(Date.now() - 3_600_000, periodEndInstant(run.periodEnd) + days * 86_400_000)).toISOString();
  for (const st of statementsOf(state, run.id)) {
    if (missingFor(state, run, st.userId) > 0) continue;
    seal(state, st, OWNER, when(1));
    if (pay) Object.assign(st, { status: "PAID", paidAt: when(3) });
  }
}

/** A customer got part of an old, already-paid job back, so the next run takes the matching share. */
function seedRefund(state: PayState, cityId: string, userId: string): void {
  const jobId = state.lines.find((l) => l.kind === "COMMISSION" && l.jobId && state.statements.some((s) => s.id === l.statementId && s.userId === userId && s.status === "PAID"))?.jobId;
  const invoice = jobId ? invoiceOf(jobId) : undefined;
  const payment = invoice?.payments.find((p) => p.status === "SUCCEEDED");
  if (!invoice || !payment || invoice.cityId !== cityId) return;
  const amountMinor = Math.round(payment.amountMinor / 500) * 100;
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  payments().refunds.push({ id: `${invoice.id}-part-refund`, paymentId: payment.id, kind: "REFUND", status: "SUCCEEDED", amountMinor, reason: "Kitchen cabinets were missed", createdAt: at, succeededAt: at });
  payment.refundedMinor += amountMinor;
  invoice.paidMinor -= amountMinor;
  invoice.amountDueMinor = invoice.totalMinor - invoice.paidMinor;
  invoice.status = "PART_PAID";
  invoice.paidAt = null;
  save();
}

function seed(db: MockDb, stamp: string): PayState {
  const state: PayState = {
    stamp,
    rules: seedRules(),
    payouts: {},
    // Silangan Crew is priced job by job; the other partner teams have a standard rate.
    standardRate: { "usr-fernhollow": null, "usr-larch": 150_000, "usr-saltmarsh": 220_000 },
    facts: {},
    earnings: {},
    runs: [],
    statements: [],
    lines: [],
    keys: {},
    nextNumber: 41,
  };
  if (db.jobs.length === 0) return state;
  const [, last, before, older] = recentPeriods(4);
  const lastEnd = periodEndInstant(last!.periodEnd);
  const byDate = db.jobs.filter((j) => isFinished(j)).sort((a, b) => a.endsAt.localeCompare(b.endsAt));

  // Most finished jobs took two people, which is what makes a split worth showing. Added to the crew before it is frozen.
  const p3 = getP3();
  byDate.forEach((job, i) => {
    if (localDay(job.endsAt) === localDay() || (i % 3 === 0 && job.cityId !== "city-santa-aurelia")) return;
    const cleaners = db.staff.filter((s) => s.kind === "STAFF" && s.active && s.cityId === job.cityId && s.id !== job.assigneeId);
    const helper = cleaners[i % Math.max(1, cleaners.length)];
    if (helper) p3.extraCrew[job.id] = [...new Set([...(p3.extraCrew[job.id] ?? []), helper.id])];
  });
  // The partner team helped on some earlier jobs too, so they have paid history to look back on.
  byDate.filter((j) => j.cityId === "city-santa-aurelia" && localDay(j.endsAt) < last!.periodStart).forEach((job, i) => {
    if (i % 3 === 1) p3.extraCrew[job.id] = [...new Set([...(p3.extraCrew[job.id] ?? []), "usr-fernhollow"])];
  });
  // Bea covered one shift in Port Marisol, so she has a payslip from each city for the same half month. Commission goes
  // on the first run after the invoice is paid, so the shift is one paid for by the oldest run, where she has pay too.
  const cover = byDate.find((j) => j.cityId === "city-port-marisol" && !!chooseCommissionRule(state.rules, { serviceId: j.serviceId, role: "STAFF", completedAt: j.endsAt }) && invoiceOf(j.id)?.status === "PAID" && Date.parse(invoiceOf(j.id)?.paidAt ?? "") < periodEndInstant(older!.periodEnd));
  if (cover) p3.extraCrew[cover.id] = [...new Set([...(p3.extraCrew[cover.id] ?? []), "usr-rosa"])];
  saveP3();
  const priced = byDate.filter((j) => crewIds(j).includes("usr-fernhollow"));
  const unpriced = priced.filter((j) => Date.parse(j.endsAt) < lastEnd).at(-1);
  for (const job of priced) {
    if (job !== unpriced) state.payouts[key(job.id, "usr-fernhollow")] = Math.round(((job.priceMinor ?? 400_000) * (job.assigneeId === "usr-fernhollow" ? 0.45 : 0.2)) / 5_000) * 5_000;
  }
  // For the draft's checklist: one finished job with nobody recorded, and one cleaner added after a job was finished.
  const inLast = byDate.filter((j) => j.cityId === "city-santa-aurelia" && localDay(j.endsAt) >= last!.periodStart && localDay(j.endsAt) <= last!.periodEnd);
  const alone = inLast.find((j) => roleOf(j.assigneeId ?? "") === "STAFF");
  const joined = [...inLast].reverse().find((j) => j !== alone && j !== unpriced);
  if (alone) factsFor(state, alone).crew = [];
  if (joined) {
    const frozen = factsFor(state, joined);
    const late = db.staff.find((s) => s.kind === "STAFF" && s.active && s.cityId === joined.cityId && !frozen.crew.some((c) => c.userId === s.id));
    if (late) {
      p3.extraCrew[joined.id] = [...(p3.extraCrew[joined.id] ?? []), late.id];
      saveP3();
    }
  }

  for (const city of ["city-santa-aurelia", "city-port-marisol"]) {
    settle(state, city, older!.periodStart, true);
    settle(state, city, before!.periodStart, true);
  }
  settle(state, "city-tanaw-bay", before!.periodStart, true);
  seedRefund(state, "city-santa-aurelia", "usr-jonah");
  settle(state, "city-port-marisol", last!.periodStart, false);

  // Santa Aurelia's last half month is waiting for approval.
  const { run } = buildRun(state, "city-santa-aurelia", last!.periodStart);
  const bea = statementsOf(state, run.id).find((s) => s.userId === "usr-rosa");
  if (bea) {
    state.lines.push({ id: uid("line"), statementId: bea.id, kind: "ADJUSTMENT", amountMinor: 38_500, jobId: null, basis: null, reason: "Bought extra microfibre cloths and degreaser", createdByName: "Liza Mendoza" });
  }
  return state;
}

let cache: PayState | null = null;

export function getPay(): PayState {
  const db = getDb();
  const stamp = `${db.seededOn}|${db.mode ?? "normal"}`;
  if (cache?.stamp === stamp) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    const stored = raw ? (JSON.parse(raw) as PayState) : null;
    if (stored?.stamp === stamp) return (cache = stored);
  } catch {
    // A bad copy reseeds below.
  }
  cache = seed(db, stamp);
  savePay();
  return cache;
}

export function savePay(): void {
  if (cache) localStorage.setItem(KEY, JSON.stringify(cache));
}

export function resetPay(): void {
  cache = null;
  localStorage.removeItem(KEY);
}
