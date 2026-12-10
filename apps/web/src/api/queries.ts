import { queryOptions } from "@tanstack/react-query";
import { crm, referenceFromLeads } from "./crm";
import { api, type Scope } from "./index";
import type { DashboardRange } from "./types";

/** Who is asking and for which city: the first two parts of every data key. */
export interface QueryScope {
  personaId: string;
  cityId: Scope;
}

const scopeKey = (s: QueryScope) => ({ city: s.cityId ?? "all" });

/**
 * Query key factory. Keys are hierarchical: [personaId, entity, { city, ...filters }].
 * The persona comes first so switching role never shows the previous role's cached
 * data, and `invalidateQueries({ queryKey: [personaId, "leads"] })` hits every city.
 * The mock scenario is not in the key; changing it resets the cache instead.
 */
/** Live data: lists that change while you watch poll every 20 s (only while the tab is visible). */
const LIVE_MS = 20_000;
const INBOX_MS = 10_000;

export const queries = {
  personas: () => queryOptions({ queryKey: ["demo", "personas"], queryFn: api.demo.personas, staleTime: Infinity }),
  // Cities, services and people change rarely.
  reference: (personaId: string) =>
    queryOptions({ queryKey: [personaId, "reference"], queryFn: __USE_MOCKS__ ? api.reference : referenceFromLeads, staleTime: 5 * 60_000 }),
  dashboard: (s: QueryScope, range: DashboardRange = "30d") =>
    queryOptions({
      queryKey: [s.personaId, "dashboard", { ...scopeKey(s), range }],
      queryFn: ({ signal }) => api.dashboard.summary(s.cityId, range, { signal }),
      refetchInterval: LIVE_MS,
      // Keep the old figures on screen while a new range or city loads, so numbers animate instead of flashing.
      placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[0] === s.personaId ? previous : undefined),
    }),
  notifications: (s: QueryScope) =>
    queryOptions({
      queryKey: [s.personaId, "notifications", scopeKey(s)],
      queryFn: ({ signal }) => api.notifications.list(s.cityId, { signal }),
      refetchInterval: LIVE_MS,
    }),
  /** Demo-only rollup rows for the dashboard and "needs attention" screens. */
  demoLeads: (s: QueryScope) =>
    queryOptions({ queryKey: [s.personaId, "leads", "demo", scopeKey(s)], queryFn: ({ signal }) => api.leads.list(s.cityId, { signal }), refetchInterval: LIVE_MS }),
  /** The inbox. Polled so new and reassigned inquiries show up on their own. */
  leads: (s: QueryScope) =>
    queryOptions({
      queryKey: [s.personaId, "leads", "inbox", scopeKey(s)],
      queryFn: ({ signal }) => crm.leads.list(s.cityId, { signal }),
      refetchInterval: INBOX_MS,
      refetchOnWindowFocus: true,
    }),
  lead: (personaId: string, id: string) =>
    queryOptions({ queryKey: [personaId, "leads", "detail", id], queryFn: ({ signal }) => crm.leads.get(id, { signal }), refetchInterval: INBOX_MS }),
  customers: (s: QueryScope) =>
    queryOptions({ queryKey: [s.personaId, "customers", "list", scopeKey(s)], queryFn: ({ signal }) => crm.customers.list(s.cityId, { signal }) }),
  customer: (personaId: string, id: string) =>
    queryOptions({ queryKey: [personaId, "customers", "detail", id], queryFn: ({ signal }) => crm.customers.get(id, { signal }) }),
  timeline: (personaId: string, id: string) =>
    queryOptions({ queryKey: [personaId, "customers", "timeline", id], queryFn: ({ signal }) => crm.customers.timeline(id, { signal }) }),
  staff: (s: QueryScope) =>
    queryOptions({ queryKey: [s.personaId, "staff", scopeKey(s)], queryFn: ({ signal }) => api.staff.list(s.cityId, { signal }) }),
  invoices: (s: QueryScope) =>
    queryOptions({ queryKey: [s.personaId, "invoices", scopeKey(s)], queryFn: ({ signal }) => api.invoices.list(s.cityId, { signal }), refetchInterval: 60_000 }),
  jobs: (s: QueryScope, range?: { from: string; to: string }) =>
    queryOptions({
      queryKey: [s.personaId, "jobs", { ...scopeKey(s), range: range ?? "all" }],
      queryFn: ({ signal }) => api.jobs.list(s.cityId, range, { signal }),
      refetchInterval: LIVE_MS,
    }),
  settings: (personaId: string) => queryOptions({ queryKey: [personaId, "settings"], queryFn: api.settings.get }),
};
