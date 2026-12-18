/**
 * Demo versions of the real API's endpoints (packages/shared shapes), served under /api/v1.
 * Role and city scoping follow the contract: managers see their city, cleaners their own inquiries,
 * partner teams nothing.
 */
import {
  AddCustomerNoteInput,
  CreateCustomerInput,
  type Customer,
  type CustomerDetail,
  type FirstTouch,
  type InboxLead,
  type LeadChannel,
  type LeadDetail,
  type LeadSla,
  PublicLeadInput,
  ReassignLeadInput,
  RecordContactInput,
  type TimelineItem,
} from "@dispatchly/shared";
import { http, HttpResponse } from "msw";
import { z } from "zod";
import type { Lead } from "@/api/types";
import { getDb, save } from "./db";
import type { MockDb } from "./fixtures";
import { type Ctx, guarded, inScope, latency, MANAGERS, type Params, problem, scenarioOf } from "./guard";
import { addEvent, candidates, nameOf, recordManual, routeNew, routingOf, sweepSla } from "./routing";

const READERS: Ctx["persona"]["role"][] = ["ADMIN", "CITY_MANAGER", "STAFF"];
export const WIDGET_KEY = "wk_demoLumbayanCleaning000001";
const isOpen = (l: Lead) => l.status === "NEW" || l.status === "ASSIGNED";
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const digits = (phone: string) => phone.replace(/\D/g, "").slice(-9);

function slaOf(l: Lead, now: number): LeadSla {
  const firstResponseMinutes = l.firstReplyAt ? Math.max(0, Math.round((Date.parse(l.firstReplyAt) - Date.parse(l.createdAt)) / 60_000)) : null;
  const closed = l.status === "BOOKED" || l.status === "LOST";
  const base = { dueAt: l.slaDueAt, breachedAt: l.breachedAt ?? null, firstResponseMinutes };
  if (l.firstReplyAt) return { ...base, state: "MET", minutesLeft: null };
  if (closed) return { ...base, state: "NONE", minutesLeft: null };
  const minutesLeft = Math.round((Date.parse(l.slaDueAt) - now) / 60_000);
  return { ...base, state: minutesLeft < 0 ? "BREACHED" : minutesLeft < 5 ? "DUE_SOON" : "ON_TRACK", minutesLeft };
}

export function toInboxLead(db: MockDb, l: Lead, now = Date.now()): InboxLead {
  const { events: _events, message: _message, breachedAt: _breachedAt, watch: _watch, ...rest } = l;
  return {
    ...rest,
    customerId: l.customerId ?? db.customers.find((c) => c.name === l.customerName && c.cityId === l.cityId)?.id ?? null,
    assigneeName: nameOf(db, l.assigneeId),
    serviceName: db.services.find((s) => s.id === l.serviceId)?.name ?? "Cleaning",
    cityName: db.cities.find((c) => c.id === l.cityId)?.name ?? "Unknown city",
    sla: slaOf(l, now),
    routingExplanation: routingOf(db, l).at(-1)?.explanation ?? null,
  };
}

export const toLeadDetail = (db: MockDb, l: Lead): LeadDetail => ({ ...toInboxLead(db, l), message: l.message ?? null, events: l.events ?? [], routing: routingOf(db, l) });

function pageOf<T>(request: Request, rows: T[]) {
  const q = new URL(request.url).searchParams;
  const page = Math.max(1, Number(q.get("page")) || 1);
  const size = Math.min(100, Math.max(1, Number(q.get("pageSize")) || 25));
  return HttpResponse.json({ items: rows.slice((page - 1) * size, page * size), total: rows.length });
}

/** A lead the caller may see; anything else reads as "not found", like the API. */
function visibleLead(ctx: Ctx, params: Params): Lead | undefined {
  return getDb().leads.find((l) => l.id === params.id && inScope(ctx, l.cityId) && (ctx.persona.role !== "STAFF" || l.assigneeId === ctx.persona.id));
}
const NO_LEAD = () => problem(404, "We couldn’t find that inquiry. It may belong to another city.");
const NO_CUSTOMER = () => problem(404, "We couldn’t find that customer. They may have been merged or belong to another city.");

const visibleCustomers = (ctx: Ctx) => getDb().customers.filter((c) => inScope(ctx, c.cityId));
const asCustomer = (ctx: Ctx, c: Customer): Customer => (ctx.persona.role === "STAFF" ? { ...c, lifetimeValueMinor: 0 } : c);
const leadsOf = (db: MockDb, c: Customer) => db.leads.filter((l) => (l.customerId ? l.customerId === c.id : l.customerName === c.name && l.cityId === c.cityId));

const SEEDED: Array<[LeadChannel, string | null, string | null]> = [
  ["GOOGLE_ADS", "google", "Deep clean, spring"],
  ["META_ADS", "facebook", "Move-out offer"],
  ["ORGANIC", null, null],
  ["REFERRAL", null, null],
  ["DIRECT", null, null],
];

/** The earliest inquiry's source. Seeded customers without one get a stable made-up source; hand-added ones have none. */
function firstTouch(db: MockDb, c: Customer): FirstTouch | null {
  const lead = leadsOf(db, c).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const base = { campaignId: null, utmSource: null, utmMedium: null, utmCampaign: null, landingPage: null, referrer: null };
  if (lead) {
    const s = lead.source;
    return { ...base, at: lead.createdAt, leadId: lead.id, channel: s.channel, utmSource: s.utmSource ?? null, utmMedium: s.utmMedium ?? null, utmCampaign: s.campaign ?? null, landingPage: s.landingPage ?? null, referrer: s.referrer ?? null };
  }
  const seeded = /^cus-(\d+)$/.exec(c.id);
  if (!seeded) return null;
  const [channel, utmSource, utmCampaign] = SEEDED[Number(seeded[1]) % SEEDED.length] as (typeof SEEDED)[number];
  return { ...base, at: c.createdAt, leadId: null, channel, utmSource, utmCampaign };
}

const words = (status: string) => status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, " ");

export function timelineOf(db: MockDb, c: Customer): TimelineItem[] {
  const items: TimelineItem[] = [];
  const service = (id: string) => db.services.find((s) => s.id === id)?.name ?? "Cleaning";
  for (const l of leadsOf(db, c)) {
    items.push({ id: `lead-in-${l.id}`, kind: "LEAD_RECEIVED", at: l.createdAt, title: `Asked about a ${service(l.serviceId).toLowerCase()}`, text: l.message ?? null, by: null, ref: { type: "lead", id: l.id } });
    for (const e of l.events ?? []) items.push({ id: `le-${e.id}`, kind: "LEAD_EVENT", at: e.at, title: "Inquiry update", text: e.text, by: e.by, ref: { type: "lead", id: l.id } });
  }
  for (const n of c.notes ?? []) {
    const merged = n.body.startsWith("Merged duplicate");
    items.push({ id: `note-${n.id}`, kind: merged ? "MERGE" : "NOTE", at: n.at, title: merged ? "Customers merged" : "Note", text: n.body, by: n.by, ref: { type: "customer", id: c.id } });
  }
  for (const j of db.jobs.filter((j) => j.customerName === c.name)) {
    items.push({ id: `job-${j.id}`, kind: "JOB", at: j.startsAt, title: `Job ${j.reference} ${words(j.status)}`, text: service(j.serviceId), by: nameOf(db, j.assigneeId), ref: { type: "job", id: j.id } });
  }
  for (const i of db.invoices.filter((i) => i.customerName === c.name)) {
    items.push({ id: `inv-${i.id}`, kind: "INVOICE", at: i.issuedAt ?? i.createdAt, title: `Invoice ${i.number} ${words(i.status)}`, text: null, by: null, ref: { type: "invoice", id: i.id } });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at));
}

/** Phone first, then email, like the API: never a second record for the same person. */
function findCustomer(db: MockDb, phone: string, email: string | undefined) {
  const byPhone = digits(phone) ? db.customers.find((c) => digits(c.phone) === digits(phone)) : undefined;
  const byEmail = email ? db.customers.find((c) => c.email?.toLowerCase() === email.toLowerCase()) : undefined;
  return { match: byPhone ?? byEmail, matchedBy: byPhone ? ("PHONE" as const) : byEmail ? ("EMAIL" as const) : null, other: byPhone && byEmail && byPhone.id !== byEmail.id ? byEmail.id : null };
}

function channelOf(a: z.infer<typeof PublicLeadInput>["attribution"]): LeadChannel {
  const source = a.utmSource?.toLowerCase() ?? "";
  if (a.gclid || (source === "google" && a.utmMedium === "cpc")) return "GOOGLE_ADS";
  if (a.fbclid || ["facebook", "instagram", "meta"].includes(source)) return "META_ADS";
  if (a.utmMedium === "referral") return "REFERRAL";
  return /google\.|bing\.|duckduckgo\./.test(a.referrer ?? "") ? "ORGANIC" : "DIRECT";
}

const Booking = PublicLeadInput.omit({ cityId: true, serviceId: true }).extend({ cityId: z.string(), serviceId: z.string() });
/** Matches the API's shape of limit: a handful per minute, then 429 with Retry-After. */
const recent: number[] = [];

function book(db: MockDb, input: z.infer<typeof Booking>) {
  const now = new Date().toISOString();
  let { match: customer } = findCustomer(db, input.phone, input.email);
  if (!customer) {
    customer = { id: uid("cus"), name: input.name, email: input.email ?? null, phone: input.phone, cityId: input.cityId, jobsCount: 0, lifetimeValueMinor: 0, lastJobAt: null, createdAt: now };
    db.customers.unshift(customer);
  }
  const a = input.attribution;
  const lead: Lead = {
    id: uid("lead"),
    customerName: input.name,
    phone: input.phone,
    email: input.email ?? null,
    cityId: input.cityId,
    serviceId: input.serviceId,
    customerId: customer.id,
    message: input.message || undefined,
    status: "NEW",
    source: { channel: channelOf(a), campaign: a.utmCampaign, gclid: a.gclid, fbclid: a.fbclid, utmSource: a.utmSource, utmMedium: a.utmMedium, utmTerm: a.utmTerm, utmContent: a.utmContent, landingPage: a.landingPage, referrer: a.referrer },
    assigneeId: null,
    createdAt: now,
    slaDueAt: new Date(Date.now() + db.settings.leadSlaMinutes * 60_000).toISOString(),
    firstReplyAt: null,
    watch: true,
  };
  db.leads.unshift(lead);
  routeNew(db, lead);
}

export const contractHandlers = [
  http.get("/api/demo/widget", async () => {
    await latency("live");
    const { cities, services } = getDb();
    return HttpResponse.json({ widgetKey: WIDGET_KEY, cities, services });
  }),

  /** Public: no persona. */
  http.post("/api/v1/leads", async ({ request }) => {
    const scenario = scenarioOf(request);
    await latency(scenario);
    if (scenario === "error") return problem(500, "Something went wrong on our side.");
    const now = Date.now();
    while (recent.length && now - (recent[0] as number) > 60_000) recent.shift();
    if (recent.length >= 5) return HttpResponse.json({ status: 429, title: "Too many requests. Please wait a minute.", code: "too_many_requests" }, { status: 429, headers: { "retry-after": "60" } });
    recent.push(now);
    const parsed = Booking.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json({ status: 400, title: "Please check the highlighted fields.", code: "validation_failed", errors: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }, { status: 400 });
    }
    const input = parsed.data;
    if (input.widgetKey !== WIDGET_KEY) return problem(404, "Not found.", "not_found");
    const db = getDb();
    if (!db.cities.some((c) => c.id === input.cityId) || !db.services.some((s) => s.id === input.serviceId)) return problem(422, "That city or type of cleaning isn’t available right now.", "unknown_city_or_service");
    // A filled honeypot is answered like a real request, and nothing is stored.
    if (!input.website) {
      book(db, input);
      save();
    }
    return HttpResponse.json({ status: "received" }, { status: 201 });
  }),

  http.get(
    "/api/v1/leads",
    guarded(READERS, (ctx, request) => {
      const db = getDb();
      const rows =
        ctx.scenario === "empty"
          ? []
          : db.leads
              .filter((l) => inScope(ctx, l.cityId) && (ctx.persona.role !== "STAFF" || l.assigneeId === ctx.persona.id))
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
              .map((l) => toInboxLead(db, l));
      return pageOf(request, rows);
    }),
  ),

  http.get(
    "/api/v1/leads/:id",
    guarded(READERS, (ctx, _request, params) => {
      const lead = visibleLead(ctx, params);
      return lead ? HttpResponse.json(toLeadDetail(getDb(), lead)) : NO_LEAD();
    }),
  ),

  http.post(
    "/api/v1/leads/:id/reassign",
    guarded(MANAGERS, async (ctx, request, params) => {
      const body = (await request.json()) as { assigneeId?: unknown; reason?: unknown };
      // Demo ids are not UUIDs, so check the reason with the contract and the person against the candidates.
      const reason = ReassignLeadInput.shape.reason.safeParse(body.reason);
      if (!reason.success) return problem(400, "Say why in a few words.", "validation_failed");
      const assigneeId = typeof body.assigneeId === "string" ? body.assigneeId : "";
      const lead = visibleLead(ctx, params);
      if (!lead) return NO_LEAD();
      if (lead.status === "BOOKED" || lead.status === "LOST") return problem(409, "This inquiry is already closed.", "lead_closed");
      if (lead.assigneeId === assigneeId) return problem(422, "They already look after this one.", "same_assignee");
      const db = getDb();
      if (!assigneeId || !candidates(db, lead).some((c) => c.userId === assigneeId)) return problem(422, "That person doesn’t cover this city and type of cleaning.", "assignee_not_eligible");
      recordManual(db, lead, assigneeId, reason.data, ctx.persona.name);
      // A new owner gets a fresh reply window.
      if (!lead.firstReplyAt) lead.slaDueAt = new Date(Date.now() + db.settings.leadSlaMinutes * 60_000).toISOString();
      save();
      return HttpResponse.json(toLeadDetail(db, lead));
    }),
  ),

  http.post(
    "/api/v1/leads/:id/contact",
    guarded(READERS, async (ctx, request, params) => {
      if (!RecordContactInput.safeParse(await request.json()).success) return problem(400, "Keep the note short.", "validation_failed");
      const lead = visibleLead(ctx, params);
      if (!lead) return NO_LEAD();
      if (!lead.assigneeId) return problem(409, "Nobody is looking after this inquiry yet.", "lead_unassigned");
      if (lead.status === "BOOKED" || lead.status === "LOST") return problem(409, "This inquiry is already closed.", "lead_closed");
      if (!lead.firstReplyAt) {
        lead.firstReplyAt = new Date().toISOString();
        if (isOpen(lead)) lead.status = "CONTACTED";
        addEvent(lead, "REPLIED", "First contact made", ctx.persona.name);
        save();
      }
      return HttpResponse.json(toLeadDetail(getDb(), lead));
    }),
  ),

  http.post(
    "/api/demo/leads/:id/expire",
    guarded(READERS, (ctx, _request, params) => {
      const lead = visibleLead(ctx, params);
      if (!lead) return NO_LEAD();
      lead.slaDueAt = new Date(Date.now() - 1000).toISOString();
      lead.watch = true;
      sweepSla(getDb());
      save();
      return new HttpResponse(null, { status: 204 });
    }),
  ),

  http.get(
    "/api/v1/customers",
    guarded(READERS, (ctx, request) => pageOf(request, ctx.scenario === "empty" ? [] : visibleCustomers(ctx).map((c) => asCustomer(ctx, c)))),
  ),

  http.post(
    "/api/v1/customers",
    guarded(MANAGERS, async (ctx, request) => {
      // Demo city ids are not UUIDs, so only the city check differs from the contract schema.
      const parsed = CreateCustomerInput.extend({ cityId: z.string().min(1) }).safeParse(await request.json());
      if (!parsed.success) return problem(400, parsed.error.issues[0]?.message ?? "Some details are missing.", "validation_failed");
      if (!inScope(ctx, parsed.data.cityId)) return problem(403, "You can only add customers in your own city.");
      const db = getDb();
      const { match, matchedBy, other } = findCustomer(db, parsed.data.phone, parsed.data.email);
      if (match) {
        if (!inScope(ctx, match.cityId)) return problem(403, "That phone or email belongs to a customer in another city.");
        return HttpResponse.json({ customer: match, created: false, matchedBy, possibleDuplicateId: other });
      }
      const customer: Customer = { id: uid("cus"), name: parsed.data.name, phone: parsed.data.phone, email: parsed.data.email ?? null, cityId: parsed.data.cityId, jobsCount: 0, lifetimeValueMinor: 0, lastJobAt: null, createdAt: new Date().toISOString() };
      db.customers.unshift(customer);
      save();
      return HttpResponse.json({ customer, created: true, matchedBy: null, possibleDuplicateId: null }, { status: 201 });
    }),
  ),

  http.post(
    "/api/v1/customers/merge",
    guarded(MANAGERS, async (ctx, request) => {
      const body = (await request.json()) as { survivorId?: string; duplicateId?: string };
      // Demo ids are not UUIDs, so only the contract's "two different records" rule is checked.
      if (!body.survivorId || !body.duplicateId || body.survivorId === body.duplicateId) {
        return problem(422, "Pick two different customers.", "same_customer");
      }
      const db = getDb();
      const mine = visibleCustomers(ctx);
      const survivor = mine.find((c) => c.id === body.survivorId);
      const duplicate = mine.find((c) => c.id === body.duplicateId);
      if (!survivor || !duplicate) return NO_CUSTOMER();
      const moved = { leads: 0, quotes: 0, bookings: 0, jobs: 0, invoices: 0, addresses: 0, notes: 0 };
      for (const l of leadsOf(db, duplicate)) {
        l.customerId = survivor.id;
        moved.leads += 1;
      }
      for (const j of db.jobs.filter((j) => j.customerName === duplicate.name)) {
        j.customerName = survivor.name;
        moved.jobs += 1;
      }
      for (const i of db.invoices.filter((i) => i.customerName === duplicate.name)) {
        i.customerName = survivor.name;
        i.customerId = survivor.id;
        moved.invoices += 1;
      }
      moved.notes = duplicate.notes?.length ?? 0;
      survivor.notes = [
        ...(survivor.notes ?? []),
        ...(duplicate.notes ?? []),
        { id: uid("note"), body: `Merged duplicate customer ${duplicate.name} (${duplicate.phone}).`, at: new Date().toISOString(), by: ctx.persona.name },
      ];
      survivor.jobsCount += duplicate.jobsCount;
      survivor.lifetimeValueMinor += duplicate.lifetimeValueMinor;
      survivor.lastJobAt = [survivor.lastJobAt, duplicate.lastJobAt].filter((d): d is string => d !== null).sort().at(-1) ?? null;
      survivor.email ??= duplicate.email;
      db.customers = db.customers.filter((c) => c.id !== duplicate.id);
      save();
      return HttpResponse.json({ survivorId: survivor.id, duplicateId: duplicate.id, moved });
    }),
  ),

  http.get(
    "/api/v1/customers/:id",
    guarded(READERS, (ctx, _request, params) => {
      const c = visibleCustomers(ctx).find((x) => x.id === params.id);
      if (!c) return NO_CUSTOMER();
      const db = getDb();
      const detail: CustomerDetail = { ...asCustomer(ctx, c), firstTouch: firstTouch(db, c), openLeadIds: leadsOf(db, c).filter(isOpen).map((l) => l.id).slice(0, 50) };
      return HttpResponse.json(detail);
    }),
  ),

  http.get(
    "/api/v1/customers/:id/timeline",
    guarded(READERS, (ctx, request, params) => {
      const c = visibleCustomers(ctx).find((x) => x.id === params.id);
      return c ? pageOf(request, timelineOf(getDb(), c)) : NO_CUSTOMER();
    }),
  ),

  http.post(
    "/api/v1/customers/:id/notes",
    guarded(READERS, async (ctx, request, params) => {
      const parsed = AddCustomerNoteInput.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Write a note first.", "validation_failed");
      const c = visibleCustomers(ctx).find((x) => x.id === params.id);
      if (!c) return NO_CUSTOMER();
      const note = { id: uid("note"), body: parsed.data.body, at: new Date().toISOString(), by: ctx.persona.name };
      c.notes = [...(c.notes ?? []), note];
      save();
      return HttpResponse.json(note, { status: 201 });
    }),
  ),
];
