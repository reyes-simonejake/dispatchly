import { isInvoiceOverdue, JobStatus, LeadStatus } from "@dispatchly/shared";
import { delay, http, HttpResponse } from "msw";
import { z } from "zod";
import { AddCustomerForm, AddLeadForm, AddStaffForm, CompanySettingsInput } from "@/api/schemas";
import type { AppNotification, Job, Lead, LeadEvent, MockScenario } from "@/api/types";
import { contractHandlers } from "./contract";
import { demoWorkingWindows, phase3Handlers } from "./phase3";
import { phase4Handlers } from "./phase4";
import { phase4bHandlers } from "./phase4b";
import { phase4cHandlers, resetPay } from "./phase4c";
import { resetP3 } from "./phase3-data";
import { insightHandlers } from "./insights";
import { resetAdSpend } from "./insights-data";
import { getDb, resetDb, save } from "./db";
import { type Ctx, guarded, inScope, MANAGERS, problem } from "./guard";
import { recordManual } from "./routing";

/**
 * Mock API. It enforces role and city scoping itself, the same way the real API
 * must (SPEC §3, §6), so the UI never filters data for authorization. The optional
 * `?cityId=` param narrows an admin's view; it can never widen a manager's scope.
 */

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
  for (const i of db.invoices.filter((i) => isInvoiceOverdue(i, new Date(now)) && i.dueAt !== null && inScope(ctx, i.cityId)).slice(-4)) {
    items.push({ id: `inv-${i.id}`, kind: "INVOICE_OVERDUE", title: `${i.customerName} is late paying`, body: `Invoice ${i.number} was due on ${new Date(i.dueAt ?? now).toLocaleDateString("en-PH", { day: "numeric", month: "short" })}.`, at: i.dueAt ?? new Date(now).toISOString(), href: `/invoices?open=${i.id}`, read: false });
  }
  for (const j of db.jobs.filter((j) => j.status === "DONE" && inScope(ctx, j.cityId) && Date.parse(j.endsAt) > now - DAY && Date.parse(j.endsAt) < now)) {
    items.push({ id: `done-${j.id}`, kind: "JOB_DONE", title: `Job done for ${j.customerName}`, body: `${j.reference} is finished. You can send the bill now.`, at: j.endsAt, href: `/jobs?open=${j.id}`, read: false });
  }
  for (const l of db.leads.filter((l) => l.breachedAt && isOpenLead(l) && inScope(ctx, l.cityId))) {
    const who = db.staff.find((p) => p.id === l.assigneeId)?.name ?? "a manager";
    items.push({ id: `moved-${l.id}`, kind: "SLA_BREACH", title: `${l.customerName} was passed to ${who}`, body: "The first person did not make contact in time.", at: l.breachedAt as string, href: `/leads?open=${l.id}`, read: false });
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

function list<T>(scenario: MockScenario, rows: T[]) {
  return HttpResponse.json(scenario === "empty" ? [] : rows);
}

export const handlers = [
  ...contractHandlers,
  ...phase3Handlers,
  ...phase4Handlers,
  ...phase4bHandlers,
  ...phase4cHandlers,
  ...insightHandlers,

  // Personas are public in the demo: the role switcher needs them before "login".
  http.get("/api/demo/personas", async () => {
    await delay(150);
    return HttpResponse.json(getDb().personas);
  }),

  http.post("/api/demo/reset", async () => {
    resetDb();
    resetP3();
    resetPay();
    resetAdSpend();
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
        .map(({ id, name }) => ({ id, name, workingWindows: demoWorkingWindows() }));
      return HttpResponse.json({ cities: db.cities, services: db.services, people });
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
      for (const lead of targets) {
        if (lead.assigneeId === parsed.data.assigneeId) continue;
        // Hand-overs go in the routing log too, so "why this person" stays true.
        if (parsed.data.assigneeId) recordManual(getDb(), lead, parsed.data.assigneeId, "Handed over from the inbox list", ctx.persona.name);
        else {
          lead.assigneeId = null;
          logLead(lead, "ASSIGNED", "Nobody is looking after this now", ctx.persona.name);
        }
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
