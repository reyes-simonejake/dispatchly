import { queryOptions } from "@tanstack/react-query";
import { api } from "./index";

/**
 * Query key factory. Keys are hierarchical: [personaId, entity, filters]. The persona
 * comes first so switching role never shows the previous role's cached data, and
 * `invalidateQueries({ queryKey: [personaId, "jobs"] })` hits every jobs variant.
 * The mock scenario is not in the key; changing it resets the cache instead.
 */
export const queries = {
  personas: () => queryOptions({ queryKey: ["demo", "personas"], queryFn: api.demo.personas, staleTime: Infinity }),
  // Cities, services and people change rarely.
  reference: (personaId: string) =>
    queryOptions({ queryKey: [personaId, "reference"], queryFn: api.reference, staleTime: 5 * 60_000 }),
  dashboard: (personaId: string) => queryOptions({ queryKey: [personaId, "dashboard"], queryFn: api.dashboard.summary }),
  leads: (personaId: string) => queryOptions({ queryKey: [personaId, "leads"], queryFn: api.leads.list }),
  customers: (personaId: string) => queryOptions({ queryKey: [personaId, "customers"], queryFn: api.customers.list }),
  staff: (personaId: string) => queryOptions({ queryKey: [personaId, "staff"], queryFn: api.staff.list }),
  invoices: (personaId: string) => queryOptions({ queryKey: [personaId, "invoices"], queryFn: api.invoices.list }),
  jobs: (personaId: string, range?: { from: string; to: string }) =>
    queryOptions({
      queryKey: [personaId, "jobs", range ?? "all"],
      queryFn: ({ signal }) => api.jobs.list(range, { signal }),
    }),
  settings: (personaId: string) => queryOptions({ queryKey: [personaId, "settings"], queryFn: api.settings.get }),
};
