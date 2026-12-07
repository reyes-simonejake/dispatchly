import { JobStatus, LeadStatus } from "@dispatchly/shared";
import { delay, http, HttpResponse } from "msw";
import { z } from "zod";
import { PERSONA_HEADER, SCENARIO_HEADER } from "@/api/demo-headers";
import { AddCustomerForm, AddLeadForm, AddStaffForm, CompanySettingsInput } from "@/api/schemas";
import type { AppNotification, DashboardRange, DashboardSummary, Job, Lead, LeadEvent, MockScenario, Persona } from "@/api/types";
import { advanceLive } from "./live";
import { getDb, resetDb, save } from "./db";

/**
 * Mock API. It enforces role and city scoping itself, the same way the real API
 * must (SPEC §3, §6), so the UI never filters data for authorization. The optional
 * `?cityId=` param narrows an admin's view; it can never widen a manager's scope.
 */

type Ctx = { persona: Persona; scenario: MockScenario; cityId: string | null };
type Params = Record<string, string | readonly string[] | undefined>;
type Guarded = (ctx: Ctx, request: Request, params: Params) => Response | Promise<Response>;

const problem = (status: number, title: string) => HttpResponse.json({ status, title }, { status });

function scenarioOf(request: Request): MockScenario {
  const value = request.headers.get(SCENARIO_HEADER);
  return value === "empty" || value === "error" || value === "slow" ? value : "live";
}

/** Wraps a handler with persona lookup, latency, the error scenario and city scope. */
function guarded(allowed: Persona["role"][] | "any", handler: Guarded) {
  return async ({ request, params }: { request: Request; params: Params }) => {
    const scenario = scenarioOf(request);
    await delay(scenario === "slow" ? 2500 : 220 + Math.round(Math.random() * 180));
    const persona = getDb().personas.find((p) => p.id === request.headers.get(PERSONA_HEADER));
    if (!persona) return problem(401, "Please choose who you are to continue.");
    if (allowed !== "any" && !allowed.includes(persona.role)) {
      return problem(403, "You don’t have permission to see this.");
    }
    if (scenario === "error") return problem(500, "Something went wrong on our side.");
    if (scenario === "live" && advanceLive(getDb())) save();
    const requested = new URL(request.url).searchParams.get("cityId");
    // Managers are pinned to their city whatever they ask for.
    const cityId = persona.cityId ?? (requested && getDb().cities.some((c) => c.id === requested) ? requested : null);
    return handler({ persona, scenario, cityId }, request, params);
  };
}

const inScope = (ctx: Ctx, cityId: string) => ctx.cityId === null || ctx.cityId === cityId;
const MANAGERS: Persona["role"][] = ["ADMIN", "CITY_MANAGER"];
const DAY = 24 * 3600_000;

function visibleJobs(ctx: Ctx): Job[] {
  const { persona } = ctx;
  const jobs = getDb().jobs.filter((job) =>
    persona.role === "STAFF" || persona.role === "SUBCONTRACTOR" ? job.assigneeId === persona.id : inScope(ctx, job.cityId),
  );
  // Subcontractors never see internal pricing (SPEC §6 rule 6).
  return persona.role === "SUBCONTRACTOR" ? jobs.map(({ priceMinor: _omit, ...job }) => job) : jobs;
}

const isOpenLead = (l: Lead) => l.status === "NEW" || l.status === "ASSIGNED";
const median = (values: number[]) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
};

const RANGES: Record<DashboardRange, { label: string; previous: string; weeks: number }> = {
  "7d": { label: "last 7 days", previous: "the 7 days before", weeks: 4 },
  "30d": { label: "last 30 days", previous: "the month before", weeks: 8 },
  "90d": { label: "last 90 days", previous: "the 90 days before", weeks: 13 },
  month: { label: "this month so far", previous: "the same days last month", weeks: 6 },
};
const parseRange = (value: string | null): DashboardRange => (value && value in RANGES ? (value as DashboardRange) : "30d");

function buildDashboard(ctx: Ctx, range: DashboardRange = "30d"): DashboardSummary {
  const db = getDb();
  const now = Date.now();
  const monthStart = new Date(now);
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  // Period length: a fixed number of days, or "this month" from the 1st until now.
  const length = range === "month" ? Math.max(DAY, now - monthStart.getTime()) : Number.parseInt(range, 10) * DAY;
  const inPeriod = (iso: string, back: number) => {
    const t = Date.parse(iso);
    return t <= now - back * length && t > now - (back + 1) * length;
  };
  const jobs = db.jobs.filter((j) => inScope(ctx, j.cityId));
  const leads = db.leads.filter((l) => inScope(ctx, l.cityId));
  const completed = (back: number) => jobs.filter((j) => (j.status === "DONE" || j.status === "PAID") && inPeriod(j.startsAt, back));
  const revenue = (back: number) => completed(back).reduce((s, j) => s + (j.priceMinor ?? 0), 0);
  const leadsIn = (back: number) => leads.filter((l) => inPeriod(l.createdAt, back));
  const bookingRate = (back: number) => {
    const list = leadsIn(back);
    return list.length === 0 ? 0 : list.filter((l) => l.status === "BOOKED").length / list.length;
  };
  const replyMinutes = (back: number) =>
    median(leadsIn(back).flatMap((l) => (l.firstReplyAt ? [Math.round((Date.parse(l.firstReplyAt) - Date.parse(l.createdAt)) / 60_000)] : [])));
  const open = leads.filter(isOpenLead);

  const revenueByCity = db.cities
    .filter((c) => inScope(ctx, c.id))
    .map((c) => ({ cityId: c.id, revenueMinor: completed(0).filter((j) => j.cityId === c.id).reduce((s, j) => s + (j.priceMinor ?? 0), 0) }));

  const sourceKeys = new Map<string, { channel: Lead["source"]["channel"]; campaign: string | null }>();
  for (const l of leadsIn(0)) sourceKeys.set(`${l.source.channel}|${l.source.campaign ?? ""}`, { channel: l.source.channel, campaign: l.source.campaign ?? null });
  const leadSources = [...sourceKeys.values()].map(({ channel, campaign }) => {
    const rows = leadsIn(0).filter((l) => l.source.channel === channel && (l.source.campaign ?? null) === campaign);
    const booked = rows.filter((l) => l.status === "BOOKED");
    // Mock attribution: a typical job value per booking. The real API attributes by job.
    const revenueMinor = booked.reduce((s, l) => s + (db.jobs.find((j) => j.serviceId === l.serviceId)?.priceMinor ?? 285_000), 0);
    const spend = db.campaigns.find((c) => c.channel === channel && c.campaign === campaign)?.spendMinor ?? null;
    // An admin viewing one city sees that city's share of shared campaign spend.
    const share = ctx.cityId === null ? 1 : 1 / db.cities.length;
    return { channel, campaign, leads: rows.length, booked: booked.length, spendMinor: spend === null ? null : Math.round(spend * share), revenueMinor };
  });

  const weekStart = now - 7 * DAY;
  const crewUtilisation = db.staff
    .filter((s) => s.kind !== "CITY_MANAGER" && s.active && inScope(ctx, s.cityId))
    .map((s) => {
      const hours = db.jobs
        .filter((j) => j.assigneeId === s.id && j.status !== "CANCELLED" && Date.parse(j.startsAt) > weekStart && Date.parse(j.startsAt) <= now + DAY)
        .reduce((sum, j) => sum + (Date.parse(j.endsAt) - Date.parse(j.startsAt)) / 3600_000, 0);
      return { personId: s.id, bookedHours: Math.round(hours * 10) / 10, availableHours: s.weeklyHours };
    });

  const weeks = RANGES[range].weeks;
  const revenueByWeek = Array.from({ length: weeks }, (_, i) => {
    const end = now - (weeks - 1 - i) * 7 * DAY;
    const start = end - 7 * DAY;
    const rows = jobs.filter((j) => (j.status === "DONE" || j.status === "PAID") && Date.parse(j.startsAt) > start && Date.parse(j.startsAt) <= end);
    return {
      weekStart: new Date(start + DAY).toISOString(),
      paidMinor: rows.filter((j) => j.status === "PAID").reduce((s, j) => s + (j.priceMinor ?? 0), 0),
      unpaidMinor: rows.filter((j) => j.status === "DONE").reduce((s, j) => s + (j.priceMinor ?? 0), 0),
    };
  });

  return {
    range,
    periodLabel: RANGES[range].label,
    previousPeriodLabel: RANGES[range].previous,
    revenueMinor: { current: revenue(0), previous: revenue(1) },
    jobsCompleted: { current: completed(0).length, previous: completed(1).length },
    leadToBooking: { current: bookingRate(0), previous: bookingRate(1) },
    medianFirstResponseMinutes: { current: replyMinutes(0), previous: replyMinutes(1) },
    openLeads: open.length,
    leadsBreachingSla: open.filter((l) => Date.parse(l.slaDueAt) < now).length,
    revenueByCity,
    revenueByWeek,
    leadSources,
    crewUtilisation,
  };
}

function buildNotifications(ctx: Ctx): AppNotification[] {
  const db = getDb();
  const now = Date.now();
  const items: AppNotification[] = [];
  for (const l of db.leads.filter((l) => isOpenLead(l) && inScope(ctx, l.cityId) && now - Date.parse(l.createdAt) < 10 * 60_000)) {
    items.push({ id: `new-${l.id}`, kind: "LEAD_NEW", title: `New inquiry: ${l.customerName}`, body: "Just asked about a cleaning. Reply within 15 minutes.", at: l.createdAt, href: `/leads?open=${l.id}`, read: false });
  }
  for (const l of db.leads.filter((l) => isOpenLead(l) && inScope(ctx, l.cityId) && Date.parse(l.slaDueAt) < now)) {
    items.push({ id: `sla-${l.id}`, kind: "SLA_BREACH", title: `${l.customerName} is waiting for a reply`, body: "They’ve waited more than 15 minutes. Call or message them now.", at: l.slaDueAt, href: `/leads?open=${l.id}`, read: false });
  }
  for (const i of db.invoices.filter((i) => i.status === "OVERDUE" && inScope(ctx, i.cityId)).slice(-4)) {
    items.push({ id: `inv-${i.id}`, kind: "INVOICE_OVERDUE", title: `${i.customerName} is late paying`, body: `Invoice ${i.number} was due on ${new Date(i.dueAt).toLocaleDateString("en-PH", { day: "numeric", month: "short" })}.`, at: i.dueAt, href: `/invoices?open=${i.id}`, read: false });
  }
  for (const j of db.jobs.filter((j) => j.status === "DONE" && inScope(ctx, j.cityId) && Date.parse(j.endsAt) > now - DAY && Date.parse(j.endsAt) < now)) {
    items.push({ id: `done-${j.id}`, kind: "JOB_DONE", title: `Job done for ${j.customerName}`, body: `${j.reference} is finished. You can send the bill now.`, at: j.endsAt, href: `/jobs?open=${j.id}`, read: false });
  }
  return items
    .map((n) => ({ ...n, read: db.readNotifications.includes(n.id) }))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 12);
}

const STATUS_WORDS: Record<Lead["status"], string> = { NEW: "New", ASSIGNED: "Assigned", CONTACTED: "Replied", QUOTED: "Price sent", BOOKED: "Booked", LOST: "Didn’t book" };
function logLead(lead: Lead, kind: LeadEvent["kind"], text: string, by: string | null) {
  const at = new Date().toISOString();
  lead.events = [...(lead.events ?? []), { id: `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, kind, at, text, by }];
}

const StatusPatch = z.object({ status: JobStatus });
const Schedule = z.object({ startsAt: z.string().datetime(), endsAt: z.string().datetime(), assigneeId: z.string() });
const Payment = z.object({ amountMinor: z.number().int().positive() });
const Reply = z.object({ message: z.string().trim().min(1).max(1000) });
const Tags = z.object({ tags: z.array(z.string().trim().min(1).max(24)).max(12) });
const Note = z.object({ body: z.string().trim().min(1).max(1000) });
const LeadStatusPatch = z.object({ status: LeadStatus });
const AssignLeads = z.object({ ids: z.array(z.string()).min(1), assigneeId: z.string().nullable() });
const Ids = z.object({ ids: z.array(z.string()).min(1) });
const CreateJob = z.object({
  customerName: z.string().min(2),
  address: z.string().min(4),
  cityId: z.string(),
  serviceId: z.string(),
  assigneeId: z.string(),
  startsAt: z.string(),
  endsAt: z.string().optional(),
  priceMinor: z.number().int().positive(),
});
const CreateInvoice = z.object({ customerName: z.string().min(2), cityId: z.string(), totalMinor: z.number().int().positive(), termsDays: z.number().int(), send: z.boolean() });

function list<T>(scenario: MockScenario, rows: T[]) {
  return HttpResponse.json(scenario === "empty" ? [] : rows);
}

export const handlers = [
  // Personas are public in the demo: the role switcher needs them before "login".
  http.get("/api/demo/personas", async () => {
    await delay(150);
    return HttpResponse.json(getDb().personas);
  }),

  http.post("/api/demo/reset", async () => {
    resetDb();
    await delay(150);
    return new HttpResponse(null, { status: 204 });
  }),

  http.get(
    "/api/reference",
    guarded("any", ({ persona, scenario }) => {
      if (scenario === "empty") return HttpResponse.json({ cities: [], services: [], people: [] });
      const db = getDb();
      const people = db.staff
        .filter((s) => (persona.role === "SUBCONTRACTOR" || persona.role === "STAFF" ? s.id === persona.id : persona.cityId === null || s.cityId === persona.cityId))
        .map(({ id, name }) => ({ id, name }));
      return HttpResponse.json({ cities: db.cities, services: db.services, people });
    }),
  ),

  http.get(
    "/api/dashboard",
    guarded(MANAGERS, (ctx, request) => {
      const summary = buildDashboard(ctx, parseRange(new URL(request.url).searchParams.get("range")));
      if (ctx.scenario !== "empty") return HttpResponse.json(summary);
      const zero = { current: 0, previous: null };
      return HttpResponse.json({
        ...summary,
        revenueMinor: zero,
        jobsCompleted: zero,
        leadToBooking: zero,
        medianFirstResponseMinutes: { current: null, previous: null },
        openLeads: 0,
        leadsBreachingSla: 0,
        revenueByCity: [],
        revenueByWeek: [],
        leadSources: [],
        crewUtilisation: [],
      } satisfies DashboardSummary);
    }),
  ),

  http.get("/api/notifications", guarded(MANAGERS, (ctx) => list(ctx.scenario, buildNotifications(ctx)))),
  http.post(
    "/api/notifications/read",
    guarded(MANAGERS, async (ctx, request) => {
      const parsed = Ids.safeParse(await request.json());
      const db = getDb();
      const ids = parsed.success ? parsed.data.ids : buildNotifications(ctx).map((n) => n.id);
      db.readNotifications = [...new Set([...db.readNotifications, ...ids])];
      save();
      return new HttpResponse(null, { status: 204 });
    }),
  ),

  http.get("/api/leads", guarded(MANAGERS, (ctx) => list(ctx.scenario, getDb().leads.filter((l) => inScope(ctx, l.cityId))))),

  http.post(
    "/api/leads",
    guarded(MANAGERS, async (ctx, request) => {
      const parsed = AddLeadForm.safeParse(await request.json());
      if (!parsed.success) return problem(400, parsed.error.issues[0]?.message ?? "Some details are missing. Check the form and try again.");
      if (ctx.persona.cityId && ctx.persona.cityId !== parsed.data.cityId) return problem(403, "You can only add customers in your own city.");
      const db = getDb();
      // Routing: the active person in the city with the fewest open leads.
      const load = (id: string) => db.leads.filter((l) => l.assigneeId === id && isOpenLead(l)).length;
      const owner = db.staff.filter((s) => s.active && s.cityId === parsed.data.cityId).sort((a, b) => load(a.id) - load(b.id))[0];
      const now = Date.now();
      const lead: Lead = {
        id: `lead-${db.leads.length + 1}-${now.toString(36)}`,
        customerName: parsed.data.name,
        phone: parsed.data.phone,
        email: parsed.data.email ?? null,
        cityId: parsed.data.cityId,
        serviceId: parsed.data.serviceId,
        status: owner ? "ASSIGNED" : "NEW",
        source: { channel: parsed.data.channel },
        assigneeId: owner?.id ?? null,
        createdAt: new Date(now).toISOString(),
        slaDueAt: new Date(now + db.settings.leadSlaMinutes * 60_000).toISOString(),
        firstReplyAt: null,
      };
      db.leads.unshift(lead);
      save();
      return HttpResponse.json(lead, { status: 201 });
    }),
  ),

  http.post(
    "/api/leads/assign",
    guarded(MANAGERS, async (ctx, request) => {
      const parsed = AssignLeads.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Pick at least one customer and who will look after them.");
      const targets = getDb().leads.filter((l) => parsed.data.ids.includes(l.id) && inScope(ctx, l.cityId));
      const who = parsed.data.assigneeId ? (getDb().staff.find((p) => p.id === parsed.data.assigneeId)?.name ?? "someone") : null;
      for (const lead of targets) {
        if (lead.assigneeId === parsed.data.assigneeId) continue;
        lead.assigneeId = parsed.data.assigneeId;
        if (lead.status === "NEW" && parsed.data.assigneeId) lead.status = "ASSIGNED";
        logLead(lead, "ASSIGNED", who ? `Handed to ${who}` : "Nobody is looking after this now", ctx.persona.name);
      }
      save();
      return HttpResponse.json({ updated: targets.length });
    }),
  ),

  http.patch(
    "/api/leads/:id/status",
    guarded(MANAGERS, async (ctx, request, params) => {
      const parsed = LeadStatusPatch.safeParse(await request.json());
      if (!parsed.success) return problem(400, "That change didn’t save. Please try again.");
      const lead = getDb().leads.find((l) => l.id === params.id && inScope(ctx, l.cityId));
      if (!lead) return problem(404, "We couldn’t find that customer. Someone may have removed them.");
      if (lead.status !== parsed.data.status) logLead(lead, "STATUS", `Marked as ${STATUS_WORDS[parsed.data.status]}`, ctx.persona.name);
      lead.status = parsed.data.status;
      if (!lead.firstReplyAt && !isOpenLead(lead)) lead.firstReplyAt = new Date().toISOString();
      save();
      return HttpResponse.json(lead);
    }),
  ),

  // Mock only: a reply is logged, not delivered. The real API sends it by SMS or email.
  http.post(
    "/api/leads/:id/reply",
    guarded(MANAGERS, async (ctx, request, params) => {
      const parsed = Reply.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Write a message first.");
      const lead = getDb().leads.find((l) => l.id === params.id && inScope(ctx, l.cityId));
      if (!lead) return problem(404, "We couldn’t find that customer. Someone may have removed them.");
      logLead(lead, "REPLIED", `Sent a message: “${parsed.data.message}”`, ctx.persona.name);
      lead.firstReplyAt ??= new Date().toISOString();
      if (isOpenLead(lead)) lead.status = "CONTACTED";
      save();
      return HttpResponse.json(lead);
    }),
  ),

  http.get("/api/customers", guarded(MANAGERS, (ctx) => list(ctx.scenario, getDb().customers.filter((c) => inScope(ctx, c.cityId))))),

  http.post(
    "/api/customers",
    guarded(MANAGERS, async (ctx, request) => {
      const parsed = AddCustomerForm.safeParse(await request.json());
      if (!parsed.success) return problem(400, parsed.error.issues[0]?.message ?? "Some details are missing. Check the form and try again.");
      if (ctx.persona.cityId && ctx.persona.cityId !== parsed.data.cityId) return problem(403, "You can only add customers in your own city.");
      const db = getDb();
      const customer = {
        id: `cus-${db.customers.length + 1}-${Date.now().toString(36)}`,
        name: parsed.data.name,
        phone: parsed.data.phone,
        email: parsed.data.email ?? null,
        cityId: parsed.data.cityId,
        jobsCount: 0,
        lifetimeValueMinor: 0,
        lastJobAt: null,
        createdAt: new Date().toISOString(),
      };
      db.customers.unshift(customer);
      save();
      return HttpResponse.json(customer, { status: 201 });
    }),
  ),

  http.patch(
    "/api/customers/:id/tags",
    guarded(MANAGERS, async (ctx, request, params) => {
      const parsed = Tags.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Labels can be up to 24 letters each.");
      const customer = getDb().customers.find((c) => c.id === params.id && inScope(ctx, c.cityId));
      if (!customer) return problem(404, "We couldn’t find that customer. Someone may have removed them.");
      customer.tags = [...new Set(parsed.data.tags)];
      save();
      return HttpResponse.json(customer);
    }),
  ),

  http.post(
    "/api/customers/:id/notes",
    guarded(MANAGERS, async (ctx, request, params) => {
      const parsed = Note.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Write a note first.");
      const customer = getDb().customers.find((c) => c.id === params.id && inScope(ctx, c.cityId));
      if (!customer) return problem(404, "We couldn’t find that customer. Someone may have removed them.");
      customer.notes = [...(customer.notes ?? []), { id: `note-${Date.now().toString(36)}`, body: parsed.data.body, at: new Date().toISOString(), by: ctx.persona.name }];
      save();
      return HttpResponse.json(customer);
    }),
  ),

  http.get("/api/staff", guarded(MANAGERS, (ctx) => list(ctx.scenario, getDb().staff.filter((s) => inScope(ctx, s.cityId))))),

  http.post(
    "/api/staff",
    guarded(MANAGERS, async (ctx, request) => {
      const parsed = AddStaffForm.safeParse(await request.json());
      if (!parsed.success) return problem(400, parsed.error.issues[0]?.message ?? "Some details are missing. Check the form and try again.");
      if (ctx.persona.cityId && ctx.persona.cityId !== parsed.data.cityId) return problem(403, "You can only add people in your own city.");
      const db = getDb();
      const member = { id: `usr-${Date.now().toString(36)}`, active: true, ...parsed.data };
      db.staff.push(member);
      save();
      return HttpResponse.json(member, { status: 201 });
    }),
  ),

  http.patch(
    "/api/staff/:id/active",
    guarded(MANAGERS, async (ctx, request, params) => {
      const body = z.object({ active: z.boolean() }).safeParse(await request.json());
      const member = getDb().staff.find((s) => s.id === params.id && inScope(ctx, s.cityId));
      if (!body.success || !member) return problem(404, "We couldn’t find that person. Someone may have removed them.");
      member.active = body.data.active;
      save();
      return HttpResponse.json(member);
    }),
  ),

  http.get(
    "/api/invoices",
    guarded(["ADMIN", "CITY_MANAGER", "SUBCONTRACTOR"], (ctx) => {
      // Subcontractor self-billing invoices are a Phase 4 entity; none exist yet.
      if (ctx.persona.role === "SUBCONTRACTOR") return HttpResponse.json([]);
      return list(ctx.scenario, getDb().invoices.filter((i) => inScope(ctx, i.cityId)));
    }),
  ),

  http.post(
    "/api/invoices",
    guarded(MANAGERS, async (ctx, request) => {
      const parsed = CreateInvoice.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Some details are missing. Check the form and try again.");
      if (ctx.persona.cityId && ctx.persona.cityId !== parsed.data.cityId) return problem(403, "You can only bill customers in your own city.");
      const db = getDb();
      const now = Date.now();
      const last = db.invoices.map((i) => Number.parseInt(i.number.slice(4), 10)).reduce((a, b) => Math.max(a, b), 2190);
      const invoice = {
        id: `inv-${db.invoices.length + 1}-${now.toString(36)}`,
        number: `INV-${last + 1}`,
        customerName: parsed.data.customerName,
        cityId: parsed.data.cityId,
        status: parsed.data.send ? ("SENT" as const) : ("DRAFT" as const),
        totalMinor: parsed.data.totalMinor,
        issuedAt: new Date(now).toISOString(),
        dueAt: new Date(now + parsed.data.termsDays * DAY).toISOString(),
        paidAt: null,
        jobReference: null,
        lastReminderAt: null,
      };
      db.invoices.push(invoice);
      save();
      return HttpResponse.json(invoice, { status: 201 });
    }),
  ),

  http.post(
    "/api/invoices/remind",
    guarded(MANAGERS, async (ctx, request) => {
      const parsed = Ids.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Pick at least one invoice first.");
      const now = new Date().toISOString();
      const targets = getDb().invoices.filter((i) => parsed.data.ids.includes(i.id) && inScope(ctx, i.cityId) && (i.status === "SENT" || i.status === "OVERDUE"));
      for (const i of targets) i.lastReminderAt = now;
      save();
      return HttpResponse.json({ updated: targets.length, skipped: parsed.data.ids.length - targets.length });
    }),
  ),

  http.post(
    "/api/invoices/:id/paid",
    guarded(MANAGERS, (ctx, _request, params) => {
      const invoice = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      if (!invoice) return problem(404, "We couldn’t find that invoice. Someone may have removed it.");
      invoice.status = "PAID";
      invoice.paidAt = new Date().toISOString();
      invoice.paidMinor = invoice.totalMinor;
      save();
      return HttpResponse.json(invoice);
    }),
  ),

  http.post(
    "/api/invoices/:id/payments",
    guarded(MANAGERS, async (ctx, request, params) => {
      const parsed = Payment.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Enter how much they paid.");
      const invoice = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      if (!invoice) return problem(404, "We couldn’t find that invoice. Someone may have removed it.");
      if (invoice.status === "PAID" || invoice.status === "DRAFT") return problem(409, "This invoice can’t take a payment right now.");
      const left = invoice.totalMinor - (invoice.paidMinor ?? 0);
      if (parsed.data.amountMinor > left) return problem(400, "That’s more than they still owe.");
      invoice.paidMinor = (invoice.paidMinor ?? 0) + parsed.data.amountMinor;
      if (invoice.paidMinor >= invoice.totalMinor) {
        invoice.status = "PAID";
        invoice.paidAt = new Date().toISOString();
      }
      save();
      return HttpResponse.json(invoice);
    }),
  ),

  // Undo for a payment: removes the last amount recorded (mock only).
  http.post(
    "/api/invoices/:id/payments/undo",
    guarded(MANAGERS, async (ctx, request, params) => {
      const parsed = Payment.safeParse(await request.json());
      const invoice = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      if (!parsed.success || !invoice) return problem(404, "We couldn’t find that payment.");
      invoice.paidMinor = Math.max(0, (invoice.paidMinor ?? (invoice.status === "PAID" ? invoice.totalMinor : 0)) - parsed.data.amountMinor);
      if (invoice.paidMinor < invoice.totalMinor && invoice.status === "PAID") {
        invoice.status = Date.parse(invoice.dueAt) < Date.now() ? "OVERDUE" : "SENT";
        invoice.paidAt = null;
      }
      save();
      return HttpResponse.json(invoice);
    }),
  ),

  http.post(
    "/api/invoices/:id/send",
    guarded(MANAGERS, (ctx, _request, params) => {
      const invoice = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      if (!invoice || invoice.status !== "DRAFT") return problem(404, "That invoice has already been sent.");
      invoice.status = "SENT";
      invoice.issuedAt = new Date().toISOString();
      save();
      return HttpResponse.json(invoice);
    }),
  ),

  http.get(
    "/api/jobs",
    guarded("any", (ctx, request) => {
      if (ctx.scenario === "empty") return HttpResponse.json([]);
      const url = new URL(request.url);
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      const jobs = visibleJobs(ctx)
        .filter((j) => (!from || j.startsAt >= from) && (!to || j.startsAt < to))
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      return HttpResponse.json(jobs);
    }),
  ),

  http.post(
    "/api/jobs",
    guarded(MANAGERS, async (ctx, request) => {
      const parsed = CreateJob.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Some details are missing. Check the form and try again.");
      if (ctx.persona.cityId && ctx.persona.cityId !== parsed.data.cityId) return problem(403, "You can only book jobs in your own city.");
      const db = getDb();
      const start = Date.parse(parsed.data.startsAt);
      const job: Job = {
        id: `job-${db.jobs.length + 1}-${Date.now().toString(36)}`,
        reference: `JB-${1040 + db.jobs.length}`,
        status: "SCHEDULED",
        ...parsed.data,
        endsAt: parsed.data.endsAt && Date.parse(parsed.data.endsAt) > start ? parsed.data.endsAt : new Date(start + 2 * 3600_000).toISOString(),
      };
      db.jobs.push(job);
      save();
      return HttpResponse.json(job, { status: 201 });
    }),
  ),

  http.patch(
    "/api/jobs/:id/status",
    guarded("any", async (ctx, request, params) => {
      const parsed = StatusPatch.safeParse(await request.json());
      if (!parsed.success) return problem(400, "That change didn’t save. Please try again.");
      const job = visibleJobs(ctx).find((j) => j.id === params.id);
      if (!job) return problem(404, "We couldn’t find that job. Someone may have removed it.");
      const stored = getDb().jobs.find((j) => j.id === job.id);
      if (!stored) return problem(404, "We couldn’t find that job. Someone may have removed it.");
      stored.status = parsed.data.status;
      save();
      const { priceMinor, ...rest } = stored;
      return HttpResponse.json(ctx.persona.role === "SUBCONTRACTOR" ? rest : { ...rest, priceMinor });
    }),
  ),

  http.patch(
    "/api/jobs/:id/schedule",
    guarded(MANAGERS, async (ctx, request, params) => {
      const parsed = Schedule.safeParse(await request.json());
      if (!parsed.success) return problem(400, "That time didn’t save. Please try again.");
      const { startsAt, endsAt, assigneeId } = parsed.data;
      if (Date.parse(endsAt) - Date.parse(startsAt) < 15 * 60_000) return problem(400, "A job needs at least 15 minutes.");
      const db = getDb();
      const job = db.jobs.find((j) => j.id === params.id && inScope(ctx, j.cityId));
      if (!job) return problem(404, "We couldn’t find that job. Someone may have removed it.");
      const person = db.staff.find((p) => p.id === assigneeId && p.active && p.cityId === job.cityId);
      if (!person) return problem(400, "That cleaner works in another city or isn’t active.");
      // Double-booking is allowed but flagged in the UI; the real API may refuse it (SPEC §5).
      Object.assign(job, { startsAt, endsAt, assigneeId });
      save();
      return HttpResponse.json(job);
    }),
  ),

  http.get("/api/settings", guarded(["ADMIN"], () => HttpResponse.json(getDb().settings))),

  http.put(
    "/api/settings",
    guarded(["ADMIN"], async (_ctx, request) => {
      const parsed = CompanySettingsInput.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Some settings are missing. Check them and try again.");
      const db = getDb();
      db.settings = { ...db.settings, ...parsed.data };
      save();
      return HttpResponse.json(db.settings);
    }),
  ),
];
