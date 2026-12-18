import { z } from "zod";
import { IsoDateTime, Uuid } from "./common.js";
import { InvoiceStatus, JobStatus, LeadChannel, Role } from "./enums.js";
import { CurrencyCode, Money, NonNegativeMoney } from "./money.js";

/** Owner: backend. A city the company operates in. */
export const City = z.object({
  id: Uuid,
  name: z.string(),
  slug: z.string(),
  timezone: z.string(),
  active: z.boolean(),
});
export type City = z.infer<typeof City>;

/** Owner: backend. A service the company sells (e.g. "Deep clean"). */
export const Service = z.object({
  id: Uuid,
  name: z.string(),
  slug: z.string(),
  defaultDurationMin: z.number().int().positive(),
  active: z.boolean(),
});
export type Service = z.infer<typeof Service>;

/** Owner: backend. A note written on a customer by the team. `by` is the author's display name. */
export const CustomerNote = z.object({
  id: Uuid,
  body: z.string(),
  at: IsoDateTime,
  by: z.string(),
});
export type CustomerNote = z.infer<typeof CustomerNote>;

/**
 * Owner: backend. A customer. Never returned to SUBCONTRACTOR (RLS denies the table; SPEC §6 rule 6).
 * `jobsCount`, `lifetimeValueMinor` and `lastJobAt` are computed, not stored.
 */
export const Customer = z.object({
  id: Uuid,
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string(),
  cityId: Uuid,
  jobsCount: z.number().int().min(0),
  lifetimeValueMinor: NonNegativeMoney,
  lastJobAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
  tags: z.array(z.string().max(50)).max(50).optional(),
  notes: z.array(CustomerNote).max(500).optional(),
});
export type Customer = z.infer<typeof Customer>;

/**
 * Owner: backend. A job as internal roles see it.
 * `assigneeId` = the crew lead (job_assignments.isLead). `startsAt`/`endsAt` = jobs.scheduledStart/End.
 * `priceMinor` comes from the linked quote/invoice; it is OMITTED for SUBCONTRACTOR (use `CrewJob` to serialise for them).
 */
export const Job = z.object({
  id: Uuid,
  reference: z.string(),
  customerName: z.string(),
  address: z.string(),
  cityId: Uuid,
  serviceId: Uuid,
  status: JobStatus,
  assigneeId: Uuid.nullable(),
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
  priceMinor: NonNegativeMoney.optional(),
});
export type Job = z.infer<typeof Job>;

/**
 * Owner: backend. A job as a SUBCONTRACTOR sees it: no money fields at all. `.strict()` makes serialising an object
 * that still carries `priceMinor` FAIL instead of leaking it (SPEC §6 rule 6).
 */
export const CrewJob = z.strictObject(Job.omit({ priceMinor: true }).shape);
export type CrewJob = z.infer<typeof CrewJob>;

/**
 * Owner: backend. Fields a SUBCONTRACTOR may change on an assigned job (db handoff point 7). Anything else is rejected.
 */
export const CrewJobUpdateInput = z.strictObject({
    status: z.enum(["IN_PROGRESS", "DONE"]).optional(),
    startedAt: IsoDateTime.optional(),
    completedAt: IsoDateTime.optional(),
    notes: z.string().trim().max(2000).optional(),
});
export type CrewJobUpdateInput = z.infer<typeof CrewJobUpdateInput>;

/**
 * Owner: backend. An invoice. `status` is the stored state; `isOverdue` is derived (sent, unpaid, past dueAt).
 * `paidMinor` = sum of succeeded payments less refunds. Never returned to SUBCONTRACTOR.
 */
export const Invoice = z.object({
  id: Uuid,
  number: z.string(),
  customerName: z.string(),
  cityId: Uuid,
  status: InvoiceStatus,
  isOverdue: z.boolean(),
  currency: CurrencyCode,
  subtotalMinor: NonNegativeMoney,
  discountMinor: NonNegativeMoney,
  taxMinor: NonNegativeMoney,
  totalMinor: NonNegativeMoney,
  paidMinor: NonNegativeMoney,
  issuedAt: IsoDateTime.nullable(),
  dueAt: IsoDateTime.nullable(),
  paidAt: IsoDateTime.nullable(),
  jobReference: z.string().nullable(),
  lastReminderAt: IsoDateTime.nullable(),
  /**
   * What the customer still owes: max(0, total - paid), from `invoiceAmountDue` (the split `computeInvoiceTotals` uses), over the stored
   * total and paid amount that the database proves at COMMIT. The API ALWAYS sends it, on the list and the detail. Optional in the schema
   * only so client-side builders written before it (mock mode) keep compiling; it becomes required in a later, announced contract change.
   */
  amountDueMinor: NonNegativeMoney.optional(),
});
export type Invoice = z.infer<typeof Invoice>;

/** Owner: backend. Kind of person on the team, as shown in staff lists (a subset of Role). */
export const StaffKind = z.enum(["STAFF", "SUBCONTRACTOR", "CITY_MANAGER"]);
export type StaffKind = z.infer<typeof StaffKind>;

/**
 * Owner: backend. A staff member or subcontractor. `cityId` is the home (first) city; `cityIds` is the full scope.
 * `weeklyHours` is derived from users.workingHours. Pay data is never included here.
 */
export const StaffMember = z.object({
  id: Uuid,
  name: z.string(),
  kind: StaffKind,
  cityId: Uuid,
  cityIds: z.array(Uuid).max(50),
  serviceIds: z.array(Uuid).max(50),
  active: z.boolean(),
  phone: z.string().nullable(),
  weeklyHours: z.number().min(0).max(168),
});
export type StaffMember = z.infer<typeof StaffMember>;

/** Owner: backend. A figure for the current period and the one before it (for delta chips). */
export const PeriodValue = z.object({ current: z.number(), previous: z.number().nullable() });
export type PeriodValue = z.infer<typeof PeriodValue>;

/** Owner: backend. Period every dashboard figure covers. */
export const DashboardRange = z.enum(["7d", "30d", "90d", "month"]);
export type DashboardRange = z.infer<typeof DashboardRange>;

/** Owner: backend. One row of the lead-source table. `spendMinor` is null for unpaid channels. */
export const LeadSourceRow = z.object({
  channel: LeadChannel,
  campaign: z.string().nullable(),
  leads: z.number().int().min(0),
  booked: z.number().int().min(0),
  spendMinor: NonNegativeMoney.nullable(),
  revenueMinor: Money,
});
export type LeadSourceRow = z.infer<typeof LeadSourceRow>;

/** Owner: backend. Booked vs available hours for one crew member in the period. */
export const CrewUtilisation = z.object({
  personId: Uuid,
  bookedHours: z.number().min(0),
  availableHours: z.number().min(0),
});
export type CrewUtilisation = z.infer<typeof CrewUtilisation>;

/**
 * Owner: backend. Owner/manager dashboard. City managers get only their cities' figures (RLS-scoped aggregates).
 * `leadToBooking` values are shares from 0 to 1.
 */
export const DashboardSummary = z.object({
  range: DashboardRange,
  periodLabel: z.string(),
  previousPeriodLabel: z.string(),
  revenueMinor: PeriodValue,
  jobsCompleted: PeriodValue,
  leadToBooking: PeriodValue,
  medianFirstResponseMinutes: z.object({ current: z.number().nullable(), previous: z.number().nullable() }),
  openLeads: z.number().int().min(0),
  leadsBreachingSla: z.number().int().min(0),
  revenueByCity: z.array(z.object({ cityId: Uuid, revenueMinor: Money })),
  revenueByWeek: z.array(z.object({ weekStart: IsoDateTime, paidMinor: Money, unpaidMinor: Money })),
  leadSources: z.array(LeadSourceRow),
  crewUtilisation: z.array(CrewUtilisation),
});
export type DashboardSummary = z.infer<typeof DashboardSummary>;

/** Owner: backend. Company-wide settings (admin only). */
export const CompanySettings = z.object({
  companyName: z.string(),
  defaultCityId: Uuid,
  leadSlaMinutes: z.number().int().min(1).max(240),
  currency: CurrencyCode,
});
export type CompanySettings = z.infer<typeof CompanySettings>;

/** Owner: backend. Body of `PUT /settings/company`. Wire format: numbers are JSON numbers (forms coerce before sending). */
export const CompanySettingsInput = z.object({
  companyName: z.string().trim().min(2, "Enter at least 2 characters.").max(80, "Keep it under 80 characters."),
  defaultCityId: Uuid,
  leadSlaMinutes: z
    .number()
    .int("Use whole minutes.")
    .min(1, "The SLA must be at least 1 minute.")
    .max(240, "Keep the SLA at 4 hours or less."),
});
export type CompanySettingsInput = z.infer<typeof CompanySettingsInput>;

/** Owner: backend. JSON shape of one `quotes.lines` element (a price snapshot; db handoff point 8). */
export const QuoteLine = z.object({
  priceItemId: Uuid.nullable(),
  description: z.string().min(1).max(200),
  qty: z.number().int().min(1),
  unitPriceMinor: NonNegativeMoney,
  totalMinor: NonNegativeMoney,
});
export type QuoteLine = z.infer<typeof QuoteLine>;

/** Owner: backend. JSON shape of one `commission_rules.tiers` element. `toMinor` null = no upper bound. */
export const CommissionTier = z.object({
  fromMinor: NonNegativeMoney,
  toMinor: NonNegativeMoney.nullable(),
  rateBps: z.number().int().min(0).max(10_000),
});
export type CommissionTier = z.infer<typeof CommissionTier>;

/** Owner: backend. A user as `GET /me` returns it. No password hash, TOTP secret or pay data, ever. */
export const CurrentUser = z.object({
  id: Uuid,
  companyId: Uuid,
  name: z.string(),
  email: z.string(),
  role: Role,
  /** Cities this user is scoped to. ADMIN sees every city regardless of this list. */
  cityIds: z.array(Uuid).max(50),
});
export type CurrentUser = z.infer<typeof CurrentUser>;

/** Owner: backend. Response of `GET /me`: who is signed in and what they may see. */
export const Session = z.object({
  user: CurrentUser,
  /** True when the role sees all cities of the company (ADMIN). */
  allCities: z.boolean(),
  /** Access token expiry, UTC. */
  expiresAt: IsoDateTime,
});
export type Session = z.infer<typeof Session>;

/** Owner: backend. Body of `POST /auth/login`. `companySlug` picks the company (the server may default it). `totp` is the 6-digit authenticator code, needed only for accounts with 2FA (401 `totp_required` when missing, `totp_invalid` when wrong or already used, `totp_not_supported` when the server cannot verify codes). */
export const LoginInput = z.object({
  companySlug: z.string().trim().min(1).max(80).optional(),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(8).max(256),
  totp: z.string().regex(/^\d{6}$/).optional(),
});
export type LoginInput = z.infer<typeof LoginInput>;

/** Owner: backend. `GET /health` (liveness). Says only that the process is up; no dependency checks. */
export const HealthResponse = z.object({ status: z.literal("ok") });
export type HealthResponse = z.infer<typeof HealthResponse>;

/** Owner: backend. `GET /health/ready` (readiness). 200 when every check is up, 503 otherwise. */
export const ReadinessResponse = z.object({
  status: z.enum(["ok", "error"]),
  checks: z.object({ database: z.enum(["up", "down"]) }),
});
export type ReadinessResponse = z.infer<typeof ReadinessResponse>;
