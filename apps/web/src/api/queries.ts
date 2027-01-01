import type { InsightQuery, MoneyInsightQuery, PayStatus } from "@dispatchly/shared";
import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { crm, referenceFromApi } from "./crm";
import { insights } from "./insights";
import { p3 } from "./phase3";
import { p4 } from "./phase4";
import { MY_PAY_PAGE_SIZE, p4c } from "./phase4c";
import { p4b, type PaymentFilters, type ReconciliationFilters } from "./phase4b";
import { api, type Scope } from "./index";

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

function report<T>(personaId: string, name: string, q: object, fetch: (signal: AbortSignal) => Promise<T>, every = 60_000) {
  return queryOptions({
    queryKey: [personaId, "dashboard", name, q],
    queryFn: ({ signal }) => fetch(signal),
    refetchInterval: every,
    // Keep the old figures on screen while a new period or city loads, so numbers change in place instead of flashing.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[0] === personaId ? previous : undefined),
  });
}

export const queries = {
  personas: () => queryOptions({ queryKey: ["demo", "personas"], queryFn: api.demo.personas, staleTime: Infinity }),
  // Cities, services and people change rarely.
  reference: (personaId: string) =>
    queryOptions({ queryKey: [personaId, "reference"], queryFn: __USE_MOCKS__ ? api.reference : referenceFromApi, staleTime: 5 * 60_000 }),
  /* Reports (Phase 5). All under [persona, "dashboard"], so one invalidation refreshes every figure. */
  overview: (personaId: string, q: InsightQuery) => report(personaId, "overview", q, (signal) => insights.overview(q, { signal }), LIVE_MS),
  campaigns: (personaId: string, q: InsightQuery) => report(personaId, "campaigns", q, (signal) => insights.campaigns(q, { signal })),
  operations: (personaId: string, q: InsightQuery) => report(personaId, "operations", q, (signal) => insights.operations(q, { signal })),
  moneyOwed: (personaId: string, q: MoneyInsightQuery) => report(personaId, "money", q, (signal) => insights.money(q, { signal })),
  notifications: (s: QueryScope) =>
    queryOptions({
      queryKey: [s.personaId, "notifications", scopeKey(s)],
      queryFn: ({ signal }) => api.notifications.list(s.cityId, { signal }),
      refetchInterval: LIVE_MS,
    }),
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
  /** Every invoice in scope (up to 500, newest first): the Invoices screen and the overdue to-do. Managers only. */
  invoices: (s: QueryScope, q = "") => {
    // The server's search: at most 100 characters, no NUL; blank means no search. The previous list stays on screen while the next one loads.
    const term = q.split("\u0000").join("").trim().slice(0, 100);
    return queryOptions({
      queryKey: [s.personaId, "invoices", "list", scopeKey(s), term],
      queryFn: ({ signal }) => p4.invoices.list({ cityId: s.cityId, q: term || undefined }, { signal }),
      placeholderData: keepPreviousData,
      refetchInterval: 60_000,
    });
  },
  /** One invoice with its lines and payments. */
  invoice: (personaId: string, invoiceId: string) =>
    queryOptions({
      queryKey: [personaId, "invoices", "detail", invoiceId],
      queryFn: ({ signal }) => p4.invoices.get(invoiceId, { signal }),
      // While a card link is out, look again now and then: only the server knows when the customer has paid.
      refetchInterval: (query) => (query.state.data?.payments.some((p) => p.status === "PENDING" && p.method === "CARD") ? 10_000 : false),
    }),
  /** Money in (ADMIN all cities, CITY_MANAGER own). Paged and filtered by the server. */
  payments: (s: QueryScope, filters: PaymentFilters) =>
    queryOptions({
      queryKey: [s.personaId, "payments", { ...scopeKey(s), ...filters }],
      queryFn: ({ signal }) => p4b.list({ ...filters, cityId: s.cityId ?? undefined }, { signal }),
      placeholderData: keepPreviousData,
      refetchInterval: LIVE_MS,
    }),
  reconciliation: (s: QueryScope, filters: ReconciliationFilters) =>
    queryOptions({
      queryKey: [s.personaId, "reconciliation", { ...scopeKey(s), ...filters }],
      queryFn: ({ signal }) => p4b.reconciliation({ ...filters, cityId: s.cityId ?? undefined }, { signal }),
      placeholderData: keepPreviousData,
      refetchInterval: 60_000,
    }),
  /** Open items to check. Under "reconciliation", so anything that reloads the books reloads these too. */
  anomalies: (s: QueryScope, page: number, pageSize: number) =>
    queryOptions({
      queryKey: [s.personaId, "reconciliation", "anomalies", { ...scopeKey(s), page, pageSize }],
      queryFn: ({ signal }) => p4b.anomalies({ page, pageSize, cityId: s.cityId ?? undefined }, { signal }),
      placeholderData: keepPreviousData,
      refetchInterval: 60_000,
    }),
  /** The invoices of one job (a voided one can be followed by a new one). */
  jobInvoices: (personaId: string, jobId: string) =>
    queryOptions({ queryKey: [personaId, "invoices", "job", jobId], queryFn: ({ signal }) => p4.invoices.list({ jobId }, { signal }) }),
  jobs: (s: QueryScope, range?: { from: string; to: string }) =>
    queryOptions({
      queryKey: [s.personaId, "jobs", { ...scopeKey(s), range: range ?? "all" }],
      queryFn: ({ signal }) => p3.jobs.list(s.cityId, range, { signal }),
      refetchInterval: LIVE_MS,
    }),
  /** One job as a manager sees it: checklist, photos, history, overrides. */
  jobDetail: (personaId: string, jobId: string) => queryOptions({ queryKey: [personaId, "jobs", "detail", jobId], queryFn: ({ signal }) => p3.jobs.get(jobId, { signal }) }),
  /** Accepted quotes that have no booking yet: what a manager can book. */
  acceptedQuotes: (s: QueryScope) =>
    queryOptions({ queryKey: [s.personaId, "quotes", "accepted", scopeKey(s)], queryFn: ({ signal }) => p3.quotes.list({ status: "ACCEPTED", cityId: s.cityId }, { signal }) }),
  /** Every quote in scope, any status: the Quotes screen. */
  quotes: (s: QueryScope) => queryOptions({ queryKey: [s.personaId, "quotes", "all", scopeKey(s)], queryFn: ({ signal }) => p3.quotes.list({ cityId: s.cityId }, { signal }), refetchInterval: LIVE_MS }),
  /** One customer's quotes, newest first. */
  customerQuotes: (personaId: string, customerId: string) =>
    queryOptions({ queryKey: [personaId, "quotes", "customer", customerId], queryFn: ({ signal }) => p3.quotes.list({ customerId }, { signal }) }),
  /** The price list for one service in one city. Never requested for a partner team. */
  priceItems: (personaId: string, q: { cityId: string; serviceId: string }) =>
    queryOptions({ queryKey: [personaId, "price-items", q], queryFn: ({ signal }) => p3.priceItems.list(q, { signal }), staleTime: 5 * 60_000 }),
  /** A customer's saved addresses, newest first. */
  addresses: (personaId: string, customerId: string) =>
    queryOptions({ queryKey: [personaId, "customers", "addresses", customerId], queryFn: ({ signal }) => p3.addresses.list(customerId, { signal }) }),
  /** Who could take a slot, best first, each with a plain-language reason. */
  crewSuggestions: (personaId: string, q: { cityId: string; serviceId: string; startsAt: string; endsAt: string }) =>
    queryOptions({ queryKey: [personaId, "schedule", "suggestions", q], queryFn: ({ signal }) => p3.schedule.suggestions(q, { signal }), staleTime: 15_000 }),
  /** The crew app. Prices, customers and other crews are not in these answers at all. */
  crewToday: (personaId: string) => queryOptions({ queryKey: [personaId, "crew", "today"], queryFn: ({ signal }) => p3.crew.today({ signal }), refetchInterval: LIVE_MS }),
  crewRange: (personaId: string, range: { from: string; to: string }) => queryOptions({ queryKey: [personaId, "crew", "range", range], queryFn: ({ signal }) => p3.crew.range(range, { signal }) }),
  crewJob: (personaId: string, jobId: string) => queryOptions({ queryKey: [personaId, "crew", "job", jobId], queryFn: ({ signal }) => p3.crew.get(jobId, { signal }) }),
  /** The customer's quote page. Public: no persona in the key. */
  publicQuote: (token: string) => queryOptions({ queryKey: ["public", "quote", token], queryFn: ({ signal }) => p3.publicQuote.get(token, { signal }), retry: false, staleTime: 0 }),
  /** A 5-minute photo link. Kept in memory only, dropped as soon as nothing shows the photo, and refetched before it can lapse. */
  photoUrl: (personaId: string, jobId: string, photoId: string) =>
    queryOptions({ queryKey: [personaId, "photo-url", photoId], queryFn: ({ signal }) => p3.photos.url(jobId, photoId, { signal }), staleTime: 4 * 60_000, gcTime: 0, retry: 1 }),
  settings: (personaId: string) => queryOptions({ queryKey: [personaId, "settings"], queryFn: api.settings.get }),
  /* Pay (Phase 4c). Everything sits under [persona, "pay"], so one invalidation refreshes runs, statements and my pay. */
  commissionRules: (personaId: string) => queryOptions({ queryKey: [personaId, "pay", "rules"], queryFn: ({ signal }) => p4c.rules.list({ signal }) }),
  payRuns: (s: QueryScope, filters: { status?: PayStatus; page: number; pageSize: number }) =>
    queryOptions({
      queryKey: [s.personaId, "pay", "runs", scopeKey(s), filters],
      queryFn: ({ signal }) => p4c.runs.list({ cityId: s.cityId ?? undefined, ...filters }, { signal }),
      placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[0] === s.personaId ? previous : undefined),
    }),
  payRun: (personaId: string, runId: string) => queryOptions({ queryKey: [personaId, "pay", "run", runId], queryFn: ({ signal }) => p4c.runs.get(runId, { signal }) }),
  payStatement: (personaId: string, statementId: string) =>
    queryOptions({ queryKey: [personaId, "pay", "statement", statementId], queryFn: ({ signal }) => p4c.statements.get(statementId, { signal }) }),
  myPay: (personaId: string) =>
    infiniteQueryOptions({
      queryKey: [personaId, "pay", "mine"],
      queryFn: ({ pageParam, signal }) => p4c.mine(pageParam, { signal }),
      initialPageParam: 1,
      getNextPageParam: (last, _all, page) => (last.length < MY_PAY_PAGE_SIZE ? undefined : page + 1),
    }),
  jobPayouts: (personaId: string, jobId: string) => queryOptions({ queryKey: [personaId, "payouts", jobId], queryFn: ({ signal }) => p4c.payouts.list(jobId, { signal }) }),
};
