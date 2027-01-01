import { z } from "zod";
import { IsoDate, IsoDateTime, MAX_PAGE, safeText, Uuid } from "./common.js";
import { CommissionKind, PayLineKind, PayStatus, Role } from "./enums.js";
import { CommissionTier } from "./entities.js";
import { CurrencyCode, MAX_MONEY_MINOR, Money, NonNegativeMoney } from "./money.js";

/**
 * Commission and pay runs (Phase 4c). Owner: backend. CONTRACT + PURE RULES. The design is docs/PAYROLL.md: read it before changing this.
 *
 * THE RULES (SPEC §4.10, §6 rules 5 and 6):
 * 1. Commission is computed from the job, never typed in. The base is the invoice's subtotal minus discount, without VAT.
 * 2. The rule is chosen by when the job was FIRST done, never by a reopen or the payment date, and is snapshotted when the commission is first earned.
 * 3. One job pays one commission per role, split equally. The shares always add up to it, to the centavo.
 * 4. What goes on a statement is always "due now minus already approved" (`payLineDelta`), so running it twice adds nothing.
 * 5. Subcontractors earn their agreed amount, never commission. Crew never see a rate, a base or a customer price.
 */

// ───────────────────────────── constants ─────────────────────────────

/** Owner: backend. Who may do what (enforced by the API AND by Postgres). Nobody ever acts on their own statement. */
export const COMMISSION_RULE_READ_ROLES: readonly Role[] = ["ADMIN", "CITY_MANAGER"];
export const COMMISSION_RULE_WRITE_ROLES: readonly Role[] = ["ADMIN"];
export const PAY_RUN_ROLES: readonly Role[] = ["ADMIN", "CITY_MANAGER"];
export const MY_PAY_ROLES: readonly Role[] = ["CITY_MANAGER", "STAFF", "SUBCONTRACTOR"];
/** Owner: backend. Roles a commission rule may name. A SUBCONTRACTOR earns an agreed amount and an ADMIN earns nothing. */
export const CommissionRole = z.enum(["STAFF", "CITY_MANAGER"]);
export type CommissionRole = z.infer<typeof CommissionRole>;
export const COMMISSION_MAX_TIERS = 10;
export const PAY_STATEMENT_MAX_LINES = 1000;

// ───────────────────────────── pure rules ─────────────────────────────

function assertMinor(name: string, value: number, min = 0): void {
  if (!Number.isSafeInteger(value) || value < min || value > MAX_MONEY_MINOR) {
    throw new RangeError(`${name} must be a whole number of minor units between ${min} and ${MAX_MONEY_MINOR}, got ${value}`);
  }
}

/** floor((2n + d) / 2d) for n >= 0: rounds half up. BigInt, because amount x amount is past 2^53. */
const divRoundHalfUp = (n: bigint, d: bigint): number => Number((2n * n + d) / (2n * d));

/** Owner: backend. Pure. Tiers start at 0, touch each other, and only the last one is open-ended. */
export function areTiersValid(tiers: readonly CommissionTier[]): boolean {
  return (
    tiers.length > 0 &&
    tiers.length <= COMMISSION_MAX_TIERS &&
    tiers.every((t, i) => {
      const last = i === tiers.length - 1;
      const startsRight = t.fromMinor === (i === 0 ? 0 : tiers[i - 1]!.toMinor);
      return startsRight && (last ? t.toMinor === null : t.toMinor !== null && t.toMinor > t.fromMinor);
    })
  );
}

/** Owner: backend. How a rule pays. The database stores the same three shapes. */
export type CommissionTerms =
  | { kind: "PERCENT"; rateBps: number }
  | { kind: "FLAT"; flatMinor: number }
  | { kind: "TIERED"; tiers: readonly CommissionTier[] };

/**
 * Owner: backend. Pure. THE commission one job pays for one role, before the split. Rounded half up ONCE. TIERED charges each slice of
 * this job's base at that slice's rate. Throws RangeError on input the database would refuse.
 */
export function commissionForJobMinor(terms: CommissionTerms, baseMinor: number): number {
  assertMinor("baseMinor", baseMinor);
  if (terms.kind === "FLAT") {
    assertMinor("flatMinor", terms.flatMinor);
    return terms.flatMinor;
  }
  const tiers = terms.kind === "PERCENT" ? [{ fromMinor: 0, toMinor: null, rateBps: terms.rateBps }] : terms.tiers;
  if (!areTiersValid(tiers)) throw new RangeError("tiers must start at 0, touch each other and end open");
  let numerator = 0n;
  for (const t of tiers) {
    if (!Number.isInteger(t.rateBps) || t.rateBps < 0 || t.rateBps > 10_000) throw new RangeError("rateBps must be between 0 and 10000");
    const slice = Math.min(baseMinor, t.toMinor ?? baseMinor) - t.fromMinor;
    if (slice > 0) numerator += BigInt(slice) * BigInt(t.rateBps);
  }
  return divRoundHalfUp(numerator, 10_000n);
}

/**
 * Owner: backend. Pure. Splits one job's commission equally. Spare centavos go one each to the lead first, then by user id, so the result
 * does not depend on input order and always adds up to `amountMinor`. Nobody on the job = an empty list.
 */
export function splitCommission(
  amountMinor: number,
  people: readonly { userId: string; isLead: boolean }[],
): { userId: string; amountMinor: number }[] {
  assertMinor("amountMinor", amountMinor);
  if (new Set(people.map((p) => p.userId)).size !== people.length) throw new RangeError("a person can be on a job only once");
  const ordered = [...people].sort((a, b) => Number(b.isLead) - Number(a.isLead) || (a.userId < b.userId ? -1 : 1));
  const each = Math.floor(amountMinor / ordered.length);
  const spare = amountMinor - each * ordered.length;
  return ordered.map((p, i) => ({ userId: p.userId, amountMinor: each + (i < spare ? 1 : 0) }));
}

/** Owner: backend. Pure. What an earned share is worth now: in step with how much of the invoice is still paid (net of refunds). */
export function commissionDueMinor(shareMinor: number, invoice: { totalMinor: number; paidMinor: number }): number {
  assertMinor("shareMinor", shareMinor);
  assertMinor("totalMinor", invoice.totalMinor);
  assertMinor("paidMinor", invoice.paidMinor);
  if (invoice.paidMinor >= invoice.totalMinor) return shareMinor; // also a zero total
  return divRoundHalfUp(BigInt(shareMinor) * BigInt(invoice.paidMinor), BigInt(invoice.totalMinor));
}

/**
 * Owner: backend. Pure. The next line for one person and job: due now minus everything on APPROVED or PAID statements. Null = no line.
 * This one subtraction covers first pay, partial refund, full refund and repayment, and makes a second run add nothing.
 */
export function payLineDelta(
  earner: "COMMISSION" | "SUBCONTRACTOR",
  dueMinor: number,
  alreadyApprovedMinor: number,
): { kind: PayLineKind; amountMinor: number } | null {
  assertMinor("dueMinor", dueMinor);
  assertMinor("alreadyApprovedMinor", alreadyApprovedMinor);
  const amountMinor = dueMinor - alreadyApprovedMinor;
  if (amountMinor === 0) return null;
  if (earner === "COMMISSION") return { kind: amountMinor > 0 ? "COMMISSION" : "REFUND_DEDUCTION", amountMinor };
  return { kind: alreadyApprovedMinor === 0 ? "SUBCONTRACTOR_PAYOUT" : "CORRECTION", amountMinor };
}

/** Owner: backend. Pure. A payout is never negative: what is left over is carried to the person's next statement (0 or negative). */
export function statementTotals(lineAmountsMinor: readonly number[]): { netMinor: number; payoutMinor: number; carryMinor: number } {
  let net = 0;
  for (const a of lineAmountsMinor) {
    if (!Number.isSafeInteger(a)) throw new RangeError(`a line must be a whole number of minor units, got ${a}`);
    net += a;
  }
  if (Math.abs(net) > MAX_MONEY_MINOR) throw new RangeError("statement total exceeds the maximum amount");
  return { netMinor: net, payoutMinor: Math.max(0, net), carryMinor: Math.min(0, net) };
}

export interface CommissionRuleKey {
  id: string;
  serviceId: string | null;
  role: Role | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

/**
 * Owner: backend. Pure. The rule for a job: in force at `completedAt` (pass the time the job was FIRST done; from inclusive, to exclusive), most specific first: service and
 * role, service only, role only, neither. Null = no commission. Overlaps are refused on write; if one existed, the latest start wins.
 */
export function chooseCommissionRule<R extends CommissionRuleKey>(
  rules: readonly R[],
  job: { serviceId: string; role: CommissionRole; completedAt: string },
): R | null {
  const at = Date.parse(job.completedAt);
  const rank = (r: R) => (r.serviceId ? 2 : 0) + (r.role ? 1 : 0);
  const fits = rules.filter(
    (r) =>
      (r.serviceId === null || r.serviceId === job.serviceId) &&
      (r.role === null || r.role === job.role) &&
      Date.parse(r.effectiveFrom) <= at &&
      (r.effectiveTo === null || at < Date.parse(r.effectiveTo)),
  );
  fits.sort((a, b) => rank(b) - rank(a) || Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom) || (a.id < b.id ? -1 : 1));
  return fits[0] ?? null;
}

/** Owner: backend. Pure. True when two rules for the SAME service and role are ever in force together. Touching ends do not overlap. */
export function commissionRulesOverlap(a: Omit<CommissionRuleKey, "id">, b: Omit<CommissionRuleKey, "id">): boolean {
  if (a.serviceId !== b.serviceId || a.role !== b.role) return false;
  const end = (r: { effectiveTo: string | null }) => (r.effectiveTo === null ? Infinity : Date.parse(r.effectiveTo));
  return Date.parse(a.effectiveFrom) < end(b) && Date.parse(b.effectiveFrom) < end(a);
}

/** Owner: backend. Pure. The half month (1 to 15, or 16 to month end) that holds a calendar date in the CITY's time zone. Both ends inclusive. */
export function payPeriodFor(date: string): { periodStart: string; periodEnd: string } {
  const [year, month, day] = IsoDate.parse(date).split("-").map(Number) as [number, number, number];
  const prefix = date.slice(0, 8);
  if (day <= 15) return { periodStart: `${prefix}01`, periodEnd: `${prefix}15` };
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { periodStart: `${prefix}16`, periodEnd: `${prefix}${lastDay}` };
}

// ───────────────────────────── commission rules ─────────────────────────────

const ruleBase = { serviceId: Uuid.nullable(), role: CommissionRole.nullable() };
const Tiers = z.array(CommissionTier).refine(areTiersValid, "Tiers must start at 0, follow on from each other, and leave the last one open.");
const rateBps = z.number().int().min(0).max(10_000);

/** Owner: backend. A rule as `GET /commission-rules` returns it. `used` = some commission was computed from it, so only its end can be set. */
export const CommissionRule = z.object({
  id: Uuid,
  serviceId: Uuid.nullable(),
  role: Role.nullable(),
  kind: CommissionKind,
  rateBps: rateBps.nullable(),
  flatMinor: NonNegativeMoney.nullable(),
  tiers: z.array(CommissionTier).nullable(),
  effectiveFrom: IsoDateTime,
  effectiveTo: IsoDateTime.nullable(),
  used: z.boolean(),
});
export type CommissionRule = z.infer<typeof CommissionRule>;

/** Owner: backend. `POST /commission-rules` (ADMIN). 422 `commission_rule_backdated`, 409 `commission_rule_overlap`. */
export const CreateCommissionRuleInput = z.discriminatedUnion("kind", [
  z.strictObject({ ...ruleBase, kind: z.literal("PERCENT"), rateBps, effectiveFrom: IsoDateTime }),
  z.strictObject({ ...ruleBase, kind: z.literal("FLAT"), flatMinor: NonNegativeMoney, effectiveFrom: IsoDateTime }),
  z.strictObject({ ...ruleBase, kind: z.literal("TIERED"), tiers: Tiers, effectiveFrom: IsoDateTime }),
]);
export type CreateCommissionRuleInput = z.infer<typeof CreateCommissionRuleInput>;

/** Owner: backend. `POST /commission-rules/:id/end` (ADMIN). The first moment the rule no longer applies; not in the past. */
export const EndCommissionRuleInput = z.strictObject({ effectiveTo: IsoDateTime });
export type EndCommissionRuleInput = z.infer<typeof EndCommissionRuleInput>;

// ───────────────────────────── pay runs and statements (managers) ─────────────────────────────

/** Owner: backend. How a commission line was worked out: the snapshot, so a manager can check the sum. Managers only. */
export const CommissionBasis = z.object({
  ruleId: Uuid,
  baseMinor: NonNegativeMoney,
  jobCommissionMinor: NonNegativeMoney,
  shareMinor: NonNegativeMoney,
  sharedBy: z.number().int().min(1),
});
export type CommissionBasis = z.infer<typeof CommissionBasis>;

/** Owner: backend. One statement line. Every computed line has a job, except BROUGHT_FORWARD. */
export const PayLine = z
  .object({
    id: Uuid,
    kind: PayLineKind,
    amountMinor: Money,
    jobId: Uuid.nullable(),
    jobReference: z.string().nullable(),
    serviceName: z.string().nullable(),
    completedAt: IsoDateTime.nullable(),
    refundId: Uuid.nullable(),
    basis: CommissionBasis.nullable(),
    reason: z.string().max(500).nullable(),
    createdByName: z.string().nullable(),
  })
  .refine((l) => l.kind === "ADJUSTMENT" || l.kind === "BROUGHT_FORWARD" || l.jobId !== null, "A computed line needs its job.");
export type PayLine = z.infer<typeof PayLine>;

export const PayStatementSummary = z.object({
  id: Uuid,
  payRunId: Uuid,
  /** "PS-000123", assigned by the database on approval; null while DRAFT. */
  number: z.string().nullable(),
  userId: Uuid,
  userName: z.string(),
  role: Role,
  status: PayStatus,
  jobCount: z.number().int().min(0),
  netMinor: Money,
  payoutMinor: NonNegativeMoney,
  /** Jobs with no agreed subcontractor amount. Above 0 blocks approval (`payout_amount_missing`). */
  missingAmountCount: z.number().int().min(0),
  /** May the caller act on it at all (says nothing about its status)? False on their own, and for a CITY_MANAGER on any manager's. */
  canAct: z.boolean(),
});
export type PayStatementSummary = z.infer<typeof PayStatementSummary>;

export const PayStatementDetail = PayStatementSummary.extend({
  cityId: Uuid,
  currency: CurrencyCode,
  periodStart: IsoDate,
  periodEnd: IsoDate,
  lines: z.array(PayLine).max(PAY_STATEMENT_MAX_LINES),
  approvedAt: IsoDateTime.nullable(),
  approvedByName: z.string().nullable(),
  paidAt: IsoDateTime.nullable(),
});
export type PayStatementDetail = z.infer<typeof PayStatementDetail>;

/**
 * Owner: backend. Something a manager should check. Only PAYOUT_AMOUNT_MISSING blocks approval. CREW_CHANGED = the crew changed after the
 * job was first finished, so this person is not paid for it automatically: add an adjustment if they should be.
 */
export const PayRunWarning = z.object({
  kind: z.enum(["NO_CREW", "NO_RULE", "PAYOUT_AMOUNT_MISSING", "CREW_CHANGED"]),
  jobId: Uuid,
  jobReference: z.string(),
  /** The person, for PAYOUT_AMOUNT_MISSING and CREW_CHANGED. */
  userId: Uuid.nullable(),
});
export type PayRunWarning = z.infer<typeof PayRunWarning>;

export const PayRunSummary = z.object({
  id: Uuid,
  cityId: Uuid,
  currency: CurrencyCode,
  periodStart: IsoDate,
  periodEnd: IsoDate,
  /** DRAFT while any statement is DRAFT; PAID when all are PAID; otherwise APPROVED. */
  status: PayStatus,
  statementCount: z.number().int().min(0),
  payoutMinor: NonNegativeMoney,
  calculatedAt: IsoDateTime,
});
export type PayRunSummary = z.infer<typeof PayRunSummary>;

export const PayRunDetail = PayRunSummary.extend({
  statements: z.array(PayStatementSummary).max(500),
  warnings: z.array(PayRunWarning).max(500),
});
export type PayRunDetail = z.infer<typeof PayRunDetail>;

/** Owner: backend. `POST /pay-runs`: build the draft for a city and half month, or recalculate it. Safe to repeat. */
export const BuildPayRunInput = z
  .strictObject({ cityId: Uuid, periodStart: IsoDate })
  .refine((v) => /-(01|16)$/.test(v.periodStart), { path: ["periodStart"], message: "A pay period starts on the 1st or the 16th." });
export type BuildPayRunInput = z.infer<typeof BuildPayRunInput>;

export const PayRunListQuery = z.object({
  cityId: Uuid.optional(),
  status: PayStatus.optional(),
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PayRunListQuery = z.infer<typeof PayRunListQuery>;

/** Owner: backend. `POST /pay-statements/:id/adjustments`. Draft only. Needs an `Idempotency-Key`. */
export const PayAdjustmentInput = z.strictObject({
  amountMinor: Money.refine((v) => v !== 0, "Enter an amount other than zero."),
  reason: safeText().pipe(z.string().trim().min(3, "Say why in at least 3 characters.").max(500, "Keep the reason under 500 characters.")),
});
export type PayAdjustmentInput = z.infer<typeof PayAdjustmentInput>;

/** Owner: backend. `POST /pay-statements/:id/approve`. The total the approver saw; 409 `pay_run_changed` if it is different now. */
export const ApprovePayStatementInput = z.strictObject({ expectedNetMinor: Money });
export type ApprovePayStatementInput = z.infer<typeof ApprovePayStatementInput>;

/** Owner: backend. `PUT /jobs/:id/assignments/:userId/payout`. Null = use the person's standard rate per job. */
export const SetPayoutInput = z.strictObject({ payoutMinor: NonNegativeMoney.nullable() });
export type SetPayoutInput = z.infer<typeof SetPayoutInput>;

/**
 * Owner: backend. A subcontractor on a job and their agreed amount: `GET /jobs/:id/payouts` (all of them) and the answer of the PUT.
 * `payoutMinor` null = their standard rate per job applies. `locked` = on an approved statement, so a PUT is 409 `payout_locked`.
 */
export const JobPayout = z.object({ userId: Uuid, userName: z.string(), payoutMinor: NonNegativeMoney.nullable(), locked: z.boolean() });
export type JobPayout = z.infer<typeof JobPayout>;

// ───────────────────────────── my pay (the person themselves) ─────────────────────────────

/** Owner: backend. STRICT: no rate, base, crew size or customer price, because each gives away the price. Carrying one FAILS. */
export const MyPayLine = z.strictObject({
  kind: PayLineKind,
  amountMinor: Money,
  jobReference: z.string().nullable(),
  serviceName: z.string().nullable(),
  completedAt: IsoDateTime.nullable(),
  /** Only on an ADJUSTMENT. */
  reason: z.string().max(500).nullable(),
});
export type MyPayLine = z.infer<typeof MyPayLine>;

/** Owner: backend. `GET /me/pay-statements`: the caller's own APPROVED and PAID statements. For a SUBCONTRACTOR this is the self-billing invoice. */
export const MyPayStatement = z.strictObject({
  id: Uuid,
  number: z.string(),
  status: PayStatus.exclude(["DRAFT"]),
  /** Tells two cities' statements for one period apart. Null = a city the person no longer works in. */
  cityName: z.string().nullable(),
  currency: CurrencyCode,
  periodStart: IsoDate,
  periodEnd: IsoDate,
  lines: z.array(MyPayLine).max(PAY_STATEMENT_MAX_LINES),
  netMinor: Money,
  payoutMinor: NonNegativeMoney,
  approvedAt: IsoDateTime,
  paidAt: IsoDateTime.nullable(),
});
export type MyPayStatement = z.infer<typeof MyPayStatement>;
