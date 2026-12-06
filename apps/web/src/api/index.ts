import { request } from "./client";
import type { CompanySettingsInput } from "./schemas";
import type {
  CompanySettings,
  Customer,
  DashboardSummary,
  Invoice,
  Job,
  JobStatus,
  Lead,
  Persona,
  Reference,
  StaffMember,
} from "./types";

/** Passed through from TanStack Query so abandoned requests are cancelled. */
type Opts = { signal?: AbortSignal };

/**
 * The only way screens talk to the server. Today these hit the MSW mock layer;
 * pointing VITE_API_URL at the real API (and swapping the demo headers for auth)
 * is the whole migration. Keep paths in sync with the backend's OpenAPI.
 */
export const api = {
  demo: {
    personas: ({ signal }: Opts = {}) => request<Persona[]>("/api/demo/personas", { signal }),
    reset: () => request<void>("/api/demo/reset", { method: "POST" }),
  },
  reference: ({ signal }: Opts = {}) => request<Reference>("/api/reference", { signal }),
  dashboard: { summary: ({ signal }: Opts = {}) => request<DashboardSummary>("/api/dashboard", { signal }) },
  leads: { list: ({ signal }: Opts = {}) => request<Lead[]>("/api/leads", { signal }) },
  customers: { list: ({ signal }: Opts = {}) => request<Customer[]>("/api/customers", { signal }) },
  staff: { list: ({ signal }: Opts = {}) => request<StaffMember[]>("/api/staff", { signal }) },
  invoices: { list: ({ signal }: Opts = {}) => request<Invoice[]>("/api/invoices", { signal }) },
  jobs: {
    list: (range?: { from: string; to: string }, { signal }: Opts = {}) =>
      request<Job[]>(`/api/jobs${range ? `?${new URLSearchParams(range).toString()}` : ""}`, { signal }),
    setStatus: (id: string, status: JobStatus) =>
      request<Job>(`/api/jobs/${encodeURIComponent(id)}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
  },
  settings: {
    get: ({ signal }: Opts = {}) => request<CompanySettings>("/api/settings", { signal }),
    update: (input: CompanySettingsInput) =>
      request<CompanySettings>("/api/settings", { method: "PUT", body: JSON.stringify(input) }),
  },
};
