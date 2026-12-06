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
  cityId: string;
  serviceId: string;
  status: LeadStatus;
  source: LeadSource;
  assigneeId: string | null;
  createdAt: IsoDateTime;
  slaDueAt: IsoDateTime;
}

export interface Customer {
  id: string;
  name: string;
  email: string | null;
  phone: string;
  cityId: string;
  jobsCount: number;
  createdAt: IsoDateTime;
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
}

export type StaffKind = "STAFF" | "SUBCONTRACTOR" | "CITY_MANAGER";

export interface StaffMember {
  id: string;
  name: string;
  kind: StaffKind;
  cityId: string;
  serviceIds: string[];
  active: boolean;
}

export interface DashboardSummary {
  periodLabel: string;
  revenueMinor: Money;
  jobsCompleted: number;
  openLeads: number;
  leadsBreachingSla: number;
  medianFirstResponseMinutes: number | null;
}

export interface CompanySettings {
  companyName: string;
  defaultCityId: string;
  leadSlaMinutes: number;
  currency: "GBP";
}

export interface Reference {
  cities: City[];
  services: Service[];
  people: Array<Pick<StaffMember, "id" | "name">>;
}

/** Mock-only: lets anyone preview each screen state. */
export type MockScenario = "live" | "empty" | "error" | "slow";
