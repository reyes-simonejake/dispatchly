import { queryOptions } from "@tanstack/react-query";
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

export const queries = {
  personas: () => queryOptions({ queryKey: ["demo", "personas"], queryFn: api.demo.personas, staleTime: Infinity }),
  // Cities, services and people change rarely.
  reference: (personaId: string) =>
    queryOptions({ queryKey: [personaId, "reference"], queryFn: api.reference, staleTime: 5 * 60_000 }),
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
  leads: (s: QueryScope) =>
    queryOptions({ queryKey: [s.personaId, "leads", scopeKey(s)], queryFn: ({ signal }) => api.leads.list(s.cityId, { signal }), refetchInterval: LIVE_MS }),
  customers: (s: QueryScope) =>
    queryOptions({ queryKey: [s.personaId, "customers", scopeKey(s)], queryFn: ({ signal }) => api.customers.list(s.cityId, { signal }) }),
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
