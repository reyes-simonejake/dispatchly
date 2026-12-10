import { request } from "./client";
import type { AddCustomerForm, AddLeadForm, AddStaffForm, CompanySettingsInput, CreateInvoiceInput, CreateJobInput } from "./schemas";
import type {
  AppNotification,
  CompanySettings,
  Customer,
  DashboardRange,
  DashboardSummary,
  Invoice,
  Job,
  JobStatus,
  Lead,
  LeadStatus,
  Persona,
  Reference,
  StaffMember,
  WidgetConfig,
} from "./types";

/** Passed through from TanStack Query so abandoned requests are cancelled. */
type Opts = { signal?: AbortSignal };
/** City scope: null means every city the caller may see. The API pins managers to theirs. */
export type Scope = string | null;

const qs = (params: Record<string, string | null | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
  const s = search.toString();
  return s ? `?${s}` : "";
};
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

/**
 * The only way screens talk to the server. Today these hit the MSW mock layer;
 * pointing VITE_API_URL at the real API (and swapping the demo headers for auth)
 * is the whole migration. Keep paths in sync with the backend's OpenAPI.
 */
export const api = {
  demo: {
    widget: ({ signal }: Opts = {}) => request<WidgetConfig>("/api/demo/widget", { signal }),
    personas: ({ signal }: Opts = {}) => request<Persona[]>("/api/demo/personas", { signal }),
    reset: () => request<void>("/api/demo/reset", { method: "POST" }),
    expireReplyTime: (leadId: string) => request<void>(`/api/demo/leads/${encodeURIComponent(leadId)}/expire`, { method: "POST" }),
  },
  reference: ({ signal }: Opts = {}) => request<Reference>("/api/reference", { signal }),
  dashboard: {
    summary: (cityId: Scope, range: DashboardRange = "30d", { signal }: Opts = {}) =>
      request<DashboardSummary>(`/api/dashboard${qs({ cityId, range: range === "30d" ? null : range })}`, { signal }),
  },
  notifications: {
    list: (cityId: Scope, { signal }: Opts = {}) => request<AppNotification[]>(`/api/notifications${qs({ cityId })}`, { signal }),
    markRead: (ids?: string[]) => request<void>("/api/notifications/read", post({ ids })),
  },
  leads: {
    list: (cityId: Scope, { signal }: Opts = {}) => request<Lead[]>(`/api/leads${qs({ cityId })}`, { signal }),
    create: (input: AddLeadForm) => request<Lead>("/api/leads", post(input)),
    assign: (ids: string[], assigneeId: string | null) => request<{ updated: number }>("/api/leads/assign", post({ ids, assigneeId })),
    setStatus: (id: string, status: LeadStatus) =>
      request<Lead>(`/api/leads/${encodeURIComponent(id)}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
    /** Mock: logs the message on the inquiry. Real API: sends it to the customer. */
    reply: (id: string, message: string) => request<Lead>(`/api/leads/${encodeURIComponent(id)}/reply`, post({ message })),
  },
  customers: {
    list: (cityId: Scope, { signal }: Opts = {}) => request<Customer[]>(`/api/customers${qs({ cityId })}`, { signal }),
    create: (input: AddCustomerForm) => request<Customer>("/api/customers", post(input)),
    setTags: (id: string, tags: string[]) => request<Customer>(`/api/customers/${encodeURIComponent(id)}/tags`, { method: "PATCH", body: JSON.stringify({ tags }) }),
    addNote: (id: string, body: string) => request<Customer>(`/api/customers/${encodeURIComponent(id)}/notes`, post({ body })),
  },
  staff: {
    list: (cityId: Scope, { signal }: Opts = {}) => request<StaffMember[]>(`/api/staff${qs({ cityId })}`, { signal }),
    create: (input: AddStaffForm) => request<StaffMember>("/api/staff", post(input)),
    setActive: (id: string, active: boolean) =>
      request<StaffMember>(`/api/staff/${encodeURIComponent(id)}/active`, { method: "PATCH", body: JSON.stringify({ active }) }),
  },
  invoices: {
    list: (cityId: Scope, { signal }: Opts = {}) => request<Invoice[]>(`/api/invoices${qs({ cityId })}`, { signal }),
    create: (input: CreateInvoiceInput) => request<Invoice>("/api/invoices", post(input)),
    remind: (ids: string[]) => request<{ updated: number; skipped: number }>("/api/invoices/remind", post({ ids })),
    markPaid: (id: string) => request<Invoice>(`/api/invoices/${encodeURIComponent(id)}/paid`, { method: "POST" }),
    send: (id: string) => request<Invoice>(`/api/invoices/${encodeURIComponent(id)}/send`, { method: "POST" }),
    recordPayment: (id: string, amountMinor: number) => request<Invoice>(`/api/invoices/${encodeURIComponent(id)}/payments`, post({ amountMinor })),
    undoPayment: (id: string, amountMinor: number) => request<Invoice>(`/api/invoices/${encodeURIComponent(id)}/payments/undo`, post({ amountMinor })),
  },
  jobs: {
    list: (cityId: Scope, range?: { from: string; to: string }, { signal }: Opts = {}) =>
      request<Job[]>(`/api/jobs${qs({ cityId, from: range?.from, to: range?.to })}`, { signal }),
    create: (input: CreateJobInput) => request<Job>("/api/jobs", post(input)),
    setStatus: (id: string, status: JobStatus) =>
      request<Job>(`/api/jobs/${encodeURIComponent(id)}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
    schedule: (id: string, input: { startsAt: string; endsAt: string; assigneeId: string }) =>
      request<Job>(`/api/jobs/${encodeURIComponent(id)}/schedule`, { method: "PATCH", body: JSON.stringify(input) }),
  },
  settings: {
    get: ({ signal }: Opts = {}) => request<CompanySettings>("/api/settings", { signal }),
    update: (input: CompanySettingsInput) => request<CompanySettings>("/api/settings", { method: "PUT", body: JSON.stringify(input) }),
  },
};
