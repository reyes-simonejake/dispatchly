/**
 * View-model types for the web app.
 *
 * Enums and Money come from the contract in @dispatchly/shared. The entity shapes
 * below are web-local because the contract does not define them yet; they are
 * listed in roles/frontend/reports/2026-12-06-phase1-shell.md as a request for the
 * backend role. When the contract adds them, delete these and import instead.
 */
import type { JobStatus, LeadSource, LeadStatus, Money, Role } from "@dispatchly/shared";

export type { JobStatus, LeadStatus, Money, Role };

/** ISO 8601 UTC timestamp string. */
export type IsoDateTime = string;

export interface City {
  id: string;
  name: string;
}

export interface Service {
  id: string;
  name: string;
}

/** A demo identity: who the mock API acts as. Replaced by real auth later. */
export interface Persona {
  id: string;
  name: string;
  role: Role;
  /** null means all cities (admin). */
  cityId: string | null;
  title: string;
}

export interface Lead {
  id: string;
  customerName: string;
  phone: string;
  email: string | null;
  cityId: string;
  serviceId: string;
  status: LeadStatus;
  source: LeadSource;
  assigneeId: string | null;
  createdAt: IsoDateTime;
  slaDueAt: IsoDateTime;
  firstReplyAt: IsoDateTime | null;
  /** Things that happened to this inquiry, oldest first. Older records may not have any. */
  events?: LeadEvent[];
  /** Mock only: what the booking form sent and who it belongs to. */
  message?: string;
  customerId?: string | null;
  /** Mock only: when the reply time last ran out, and whether the demo timer watches this inquiry. */
  breachedAt?: string;
  watch?: boolean;
}

export type LeadEventKind = "ASSIGNED" | "REPLIED" | "STATUS" | "NOTE";

export interface LeadEvent {
  id: string;
  kind: LeadEventKind;
  at: IsoDateTime;
  /** Plain-language line shown in the timeline, e.g. "Sent a message: …". */
  text: string;
  /** Who did it; null for the system. */
  by: string | null;
}

export interface Customer {
  id: string;
  name: string;
  email: string | null;
  phone: string;
  cityId: string;
  jobsCount: number;
  lifetimeValueMinor: Money;
  lastJobAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  /** Short labels the team adds, e.g. "Has a dog". */
  tags?: string[];
  notes?: CustomerNote[];
}

export interface CustomerNote {
  id: string;
  body: string;
  at: IsoDateTime;
  /** Display name of whoever wrote it. */
  by: string;
}

export interface Job {
  id: string;
  reference: string;
  customerName: string;
  address: string;
  cityId: string;
  serviceId: string;
  status: JobStatus;
  assigneeId: string;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
  /** Omitted by the API for subcontractors (SPEC §6 rule 6). */
  priceMinor?: Money;
  /** Everyone on the job; `assigneeId` is the lead (or the first person). Set by the contract endpoints. */
  assignees?: Array<{ userId: string; name: string; kind: "STAFF" | "SUBCONTRACTOR"; isLead: boolean }>;
  checklistDone?: number;
  checklistTotal?: number;
}

export type InvoiceStatus = "DRAFT" | "SENT" | "PAID" | "OVERDUE";

export interface Invoice {
  id: string;
  number: string;
  customerName: string;
  cityId: string;
  status: InvoiceStatus;
  totalMinor: Money;
  issuedAt: IsoDateTime;
  dueAt: IsoDateTime;
  paidAt: IsoDateTime | null;
  jobReference: string | null;
  lastReminderAt: IsoDateTime | null;
  /** Paid so far, for part payments. Missing means nothing paid yet (or all of it, when PAID). */
  paidMinor?: Money;
}

export type StaffKind = "STAFF" | "SUBCONTRACTOR" | "CITY_MANAGER";

export interface StaffMember {
  id: string;
  name: string;
  kind: StaffKind;
  cityId: string;
  serviceIds: string[];
  active: boolean;
  phone: string;
  /** Hours available per week; booked hours come from jobs. */
  weeklyHours: number;
}

/** A figure for the current period and the one before it, for delta chips. */
export interface PeriodValue {
  current: number;
  previous: number | null;
}

export interface LeadSourceRow {
  channel: Lead["source"]["channel"];
  campaign: string | null;
  leads: number;
  booked: number;
  /** null for unpaid channels (website, referral, direct). */
  spendMinor: Money | null;
  revenueMinor: Money;
}

export interface CrewUtilisation {
  personId: string;
  bookedHours: number;
  availableHours: number;
}

/** The period every dashboard figure covers. */
export type DashboardRange = "7d" | "30d" | "90d" | "month";

export interface DashboardSummary {
  range?: DashboardRange;
  periodLabel: string;
  previousPeriodLabel: string;
  revenueMinor: PeriodValue;
  jobsCompleted: PeriodValue;
  /** Share of leads created in the period that booked, 0 to 1. */
  leadToBooking: PeriodValue;
  medianFirstResponseMinutes: { current: number | null; previous: number | null };
  openLeads: number;
  leadsBreachingSla: number;
  revenueByCity: Array<{ cityId: string; revenueMinor: Money }>;
  /** Completed-job value per week, oldest first: paid vs still to be paid. */
  revenueByWeek: Array<{ weekStart: IsoDateTime; paidMinor: Money; unpaidMinor: Money }>;
  leadSources: LeadSourceRow[];
  crewUtilisation: CrewUtilisation[];
}

export type NotificationKind = "SLA_BREACH" | "INVOICE_OVERDUE" | "JOB_DONE" | "LEAD_NEW";

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  at: IsoDateTime;
  href: string;
  read: boolean;
}

export interface CompanySettings {
  companyName: string;
  defaultCityId: string;
  leadSlaMinutes: number;
  currency: "PHP";
}

export interface Reference {
  cities: City[];
  services: Service[];
  people: Array<Pick<StaffMember, "id" | "name"> & { role?: Role; cityIds?: string[]; workingWindows?: Array<{ startsAt: string; endsAt: string }> }>;
}

/** Mock-only: lets anyone preview each screen state. */
export type MockScenario = "live" | "empty" | "error" | "slow";

/** What the public booking form needs to know about the business. */
export interface WidgetConfig {
  widgetKey: string;
  cities: City[];
  services: Service[];
}
