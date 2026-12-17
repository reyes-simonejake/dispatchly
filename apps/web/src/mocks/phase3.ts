/**
 * Demo versions of the Phase 3 endpoints (quotes, booking, scheduling, jobs, crew, photos), served under /api/v1 with the contract's shapes.
 * They enforce what the real API enforces (roles, one-step job moves, the checklist rule, conflicts and overrides, crew views without prices),
 * so the screens are tested against the same rules, never against a friendlier mock.
 */
import {
  computeQuoteMoney,
  discountReasonProblem,
  type CrewJobDetail,
  type CrewJobView,
  type CrewSuggestion,
  type JobAssignee,
  type JobDetail,
  type JobPhoto,
  type JobSummary,
  type CustomerAddress,
  type PriceListItem,
  type Quote,
  PHOTO_MAX_BYTES,
  PHOTO_MAX_PER_JOB,
  PHOTO_MIME_TYPES,
  type PublicQuote,
  type ScheduleConflict,
} from "@dispatchly/shared";
import { delay, http, HttpResponse } from "msw";
import type { Job } from "@/api/types";
import { getDb, save } from "./db";
import { type Ctx, guarded, inScope, latency, MANAGERS, problem, scenarioOf } from "./guard";
import { ensureJob, getP3, type MockPhoto, type MockQuote, PRICE_ITEMS, saveP3, TRAVEL_BUFFER_MIN } from "./phase3-data";

const CREW: Ctx["persona"]["role"][] = ["STAFF", "SUBCONTRACTOR"];
const ALL: Ctx["persona"]["role"][] = ["ADMIN", "CITY_MANAGER", "STAFF", "SUBCONTRACTOR"];
const DAY = 86_400_000;
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const iso = (t: number) => new Date(t).toISOString();

/** A problem body like the real API's: status, title, stable code, and extra members for a conflict. */
const issue = (status: number, code: string, detail: string, extra: Record<string, unknown> = {}) => HttpResponse.json({ status, title: detail, detail, code, ...extra }, { status });
const missing = (what: string) => problem(404, `We couldn’t find that ${what}. It may belong to another city or someone may have removed it.`);

// ───────────── helpers ─────────────

const crewOf = (job: Job): string[] => {
  const p3 = getP3();
  return [...new Set([job.assigneeId, ...(p3.extraCrew[job.id] ?? [])].filter(Boolean))];
};
const nameOf = (id: string) => getDb().staff.find((s) => s.id === id)?.name ?? "Someone on the team";
const kindOf = (id: string): "STAFF" | "SUBCONTRACTOR" => (getDb().staff.find((s) => s.id === id)?.kind === "SUBCONTRACTOR" ? "SUBCONTRACTOR" : "STAFF");
const assigneesOf = (job: Job): JobAssignee[] => crewOf(job).map((userId, i) => ({ userId, name: nameOf(userId), kind: kindOf(userId), isLead: i === 0 }));
const serviceName = (id: string) => getDb().services.find((s) => s.id === id)?.name ?? "Cleaning";

export function summaryOf(job: Job): JobSummary {
  const list = getP3().checklists[job.id] ?? [];
  return {
    id: job.id,
    reference: job.reference,
    status: job.status,
    cityId: job.cityId,
    serviceId: job.serviceId,
    serviceName: serviceName(job.serviceId),
    customerId: getDb().customers.find((c) => c.name === job.customerName)?.id ?? `cus-of-${job.id}`,
    customerName: job.customerName,
    addressLine: job.address ?? "",
    scheduledStart: job.startsAt,
    scheduledEnd: job.endsAt,
    assignees: assigneesOf(job),
    priceMinor: job.priceMinor ?? null,
    checklistDone: list.filter((i) => i.done).length,
    checklistTotal: list.length,
  };
}

const PREFIX: Record<string, string> = { "city-santa-aurelia": "11", "city-port-marisol": "12", "city-tanaw-bay": "13", "city-san-isidoro": "14" };
const addressOf = (job: Job) => {
  const [first, ...rest] = (job.address ?? "").split(",");
  const n = [...job.id].reduce((s, ch) => s + ch.charCodeAt(0), 0);
  return {
    line1: (first ?? "").trim(),
    line2: rest.length ? rest.join(",").trim() : null,
    postcode: `${PREFIX[job.cityId] ?? "10"}${String(10 + (n % 80))}`,
    contactName: n % 3 === 0 ? null : ["Aling Nena (caretaker)", "Mr. Tan (front desk)", "Kuya Benny (guard)"][n % 3] ?? null,
    accessNotes: n % 2 === 0 ? "Ring the bell twice. Keys are with the guard at the gate." : null,
    latitude: null,
    longitude: null,
  };
};

function photoMeta(p: MockPhoto, viewerId: string): JobPhoto {
  return { id: p.id, kind: p.kind, status: p.status, mimeType: p.mimeType as JobPhoto["mimeType"], sizeBytes: p.sizeBytes, caption: p.caption, takenAt: null, createdAt: p.createdAt, mine: p.byUserId === viewerId };
}

export function detailOf(job: Job, viewerId: string): JobDetail {
  const p3 = getP3();
  const events = p3.events[job.id] ?? [];
  return {
    ...summaryOf(job),
    bookingId: `booking-${job.id}`,
    quoteId: p3.quotes.find((q) => q.bookedJobId === job.id)?.id ?? null,
    address: { id: `addr-${job.id}`, ...addressOf(job) },
    startedAt: events.find((e) => e.to === "IN_PROGRESS")?.at ?? null,
    completedAt: events.find((e) => e.to === "DONE")?.at ?? null,
    onSiteMinutes: null,
    cancelledAt: job.status === "CANCELLED" ? (events.at(-1)?.at ?? null) : null,
    cancelReason: job.status === "CANCELLED" ? "Cancelled by a manager." : null,
    notes: p3.notes[job.id] ?? null,
    checklist: p3.checklists[job.id] ?? [],
    photos: (p3.photos[job.id] ?? []).filter((p) => p.status === "READY").map((p) => photoMeta(p, viewerId)),
    events: events.map((e) => ({ id: e.id, from: e.from, to: e.to, at: e.at, actorName: e.actorName })),
    overrides: (p3.overrides[job.id] ?? []).map((o) => ({ ...o })),
  };
}

/** SEC-32, same rule as the database: open from 24 hours before the start until 48 hours after the job ends. Hidden jobs have no address at all. */
function siteOf(job: Job, completedAt: string | null) {
  const opensAt = iso(Date.parse(job.startsAt) - 24 * 3_600_000);
  const ended = job.status === "CANCELLED" ? (getP3().events[job.id] ?? []).at(-1)?.at ?? job.endsAt : completedAt;
  const closesAt = ended ? iso(Date.parse(ended) + 48 * 3_600_000) : null;
  const now = Date.now();
  return { visible: now >= Date.parse(opensAt) && (closesAt === null || now < Date.parse(closesAt)), opensAt, closesAt };
}

/** Crew screens are built field by field: a price, customer name or another crew member has nowhere to come from. */
export function crewViewOf(job: Job): CrewJobView {
  const { checklistDone, checklistTotal } = summaryOf(job);
  const list = getP3().checklists[job.id] ?? [];
  const events = getP3().events[job.id] ?? [];
  const completedAt = events.find((e) => e.to === "DONE")?.at ?? null;
  const site = siteOf(job, completedAt);
  return {
    id: job.id,
    reference: job.reference,
    status: job.status,
    serviceName: serviceName(job.serviceId),
    scheduledStart: job.startsAt,
    scheduledEnd: job.endsAt,
    address: site.visible ? addressOf(job) : null,
    site,
    startedAt: events.find((e) => e.to === "IN_PROGRESS")?.at ?? null,
    completedAt,
    onSiteMinutes: null,
    notes: getP3().notes[job.id] ?? null,
    cancelReason: null,
    checklistDone,
    checklistTotal,
    requiredRemaining: list.filter((i) => i.required && !i.done).length,
  };
}

export function crewDetailOf(job: Job, viewerId: string): CrewJobDetail {
  const p3 = getP3();
  return {
    ...crewViewOf(job),
    checklist: p3.checklists[job.id] ?? [],
    photos: (p3.photos[job.id] ?? []).filter((p) => p.status === "READY").map((p) => photoMeta(p, viewerId)),
    events: (p3.events[job.id] ?? []).map((e) => ({ id: e.id, from: e.from, to: e.to, at: e.at, byMe: e.actorId === viewerId })),
  };
}

const managerJob = (ctx: Ctx, id: string | readonly string[] | undefined) => getDb().jobs.find((j) => j.id === id && inScope(ctx, j.cityId));
const crewJob = (ctx: Ctx, id: string | readonly string[] | undefined) => getDb().jobs.find((j) => j.id === id && crewOf(j).includes(ctx.persona.id));
const body = async <T>(request: Request): Promise<T | null> => {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
};

// ───────────── conflicts ─────────────

export function findConflicts(userIds: string[], start: number, end: number, excludeJobId?: string): ScheduleConflict[] {
  const db = getDb();
  const p3 = getP3();
  const out: ScheduleConflict[] = [];
  const buffer = TRAVEL_BUFFER_MIN * 60_000;
  for (const userId of userIds) {
    const userName = nameOf(userId);
    for (const j of db.jobs) {
      if (j.id === excludeJobId || j.status === "CANCELLED" || !crewOf(j).includes(userId)) continue;
      const s = Date.parse(j.startsAt);
      const e = Date.parse(j.endsAt);
      if (s < end + buffer && e + buffer > start) out.push({ userId, userName, kind: "DOUBLE_BOOKED", refId: j.id, startsAt: j.startsAt, endsAt: j.endsAt });
    }
    for (const t of p3.timeOff) {
      if (t.userId === userId && Date.parse(t.startsAt) < end && Date.parse(t.endsAt) > start) out.push({ userId, userName, kind: "TIME_OFF", refId: t.id, startsAt: t.startsAt, endsAt: t.endsAt });
    }
    const dayStart = new Date(start).setHours(0, 0, 0, 0);
    if (start < dayStart + 7 * 3_600_000 || end > dayStart + 20 * 3_600_000) {
      const day = new Date(start);
      day.setHours(7, 0, 0, 0);
      const close = new Date(start);
      close.setHours(20, 0, 0, 0);
      out.push({ userId, userName, kind: "OUTSIDE_HOURS", refId: null, startsAt: iso(day.getTime()), endsAt: iso(close.getTime()) });
    }
  }
  return out;
}

const isManager = (ctx: Ctx) => MANAGERS.includes(ctx.persona.role);

/** Where a manager's change is checked against everyone's calendar; repeated with `override.reason`, it goes through and is recorded. */
function guardSchedule(ctx: Ctx, userIds: string[], start: number, end: number, override: { reason?: unknown } | undefined, excludeJobId: string | undefined, jobIdForRecord: () => string | null) {
  const conflicts = findConflicts(userIds, start, end, excludeJobId);
  if (conflicts.length === 0) return null;
  if (!override) return issue(409, "schedule_conflict", "That time clashes with someone’s schedule.", { conflicts, overrideAllowed: isManager(ctx) });
  const reason = typeof override.reason === "string" ? override.reason.trim() : "";
  if (reason.length < 5) return issue(422, "validation_failed", "Say why in at least 5 characters.");
  const jobId = jobIdForRecord();
  if (jobId) {
    const p3 = getP3();
    for (const c of new Map(conflicts.map((c) => [c.userId, c])).values()) {
      (p3.overrides[jobId] ??= []).push({ userId: c.userId, userName: c.userName, reason, actorName: ctx.persona.name, at: iso(Date.now()) });
    }
  }
  return null;
}

// ───────────── job moves ─────────────

function move(job: Job, to: Job["status"], actor: Ctx["persona"]): void {
  const p3 = getP3();
  (p3.events[job.id] ??= []).push({ id: uid("evt"), from: job.status, to, at: iso(Date.now()), actorId: actor.id, actorName: actor.name });
  job.status = to;
  save();
  saveP3();
}

type Gate = Response | null;
function gate(job: Job, to: "IN_PROGRESS" | "DONE"): Gate {
  if (job.status === "DONE" || job.status === "PAID" || job.status === "CANCELLED") return issue(409, "job_closed", "That job is finished or cancelled.");
  const from = job.status;
  if (!((from === "SCHEDULED" && to === "IN_PROGRESS") || (from === "IN_PROGRESS" && to === "DONE"))) return issue(409, "job_invalid_transition", "Jobs move one step at a time.");
  if (to === "DONE") {
    const list = getP3().checklists[job.id] ?? [];
    if (list.length === 0) return issue(409, "job_checklist_missing", "This job has no checklist.");
    if (list.some((i) => i.required && !i.done)) return issue(409, "job_checklist_incomplete", "Required checklist items are still open.");
  }
  return null;
}

// ───────────── crew suggestions ─────────────

const hash = (s: string) => [...s].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);

export function suggestCrew(cityId: string, serviceId: string, start: number, end: number, excludeJobId?: string): CrewSuggestion[] {
  const db = getDb();
  const pool = db.staff.filter((s) => s.kind !== "CITY_MANAGER" && s.active && s.cityId === cityId && s.serviceIds.includes(serviceId));
  const rows = pool.map((s) => {
    const conflicts = findConflicts([s.id], start, end, excludeJobId);
    const kinds = [...new Set(conflicts.map((c) => c.kind))];
    const dayStart = new Date(start).setHours(0, 0, 0, 0);
    const jobsThatDay = db.jobs.filter((j) => j.id !== excludeJobId && j.status !== "CANCELLED" && crewOf(j).includes(s.id) && Date.parse(j.startsAt) >= dayStart && Date.parse(j.startsAt) < dayStart + DAY).length;
    const h = hash(s.id);
    const distanceKm = Math.round((0.8 + (h % 90) / 10) * 10) / 10;
    const rating = Math.round((4.2 + (h % 8) / 10) * 10) / 10;
    const ratingCount = 8 + (h % 60);
    const free = kinds.length === 0;
    const why = free
      ? "Free at that time."
      : kinds.includes("TIME_OFF")
        ? "On time off then."
        : kinds.includes("DOUBLE_BOOKED")
          ? "Already has a job at that time."
          : "Outside their working hours.";
    const explanation = `${why} ${distanceKm.toFixed(1)} km from the previous job. Rated ${rating.toFixed(1)} (${ratingCount} reviews). ${jobsThatDay === 0 ? "No other job that day." : `${jobsThatDay} other ${jobsThatDay === 1 ? "job" : "jobs"} that day.`}`;
    return { userId: s.id, name: s.name, kind: kindOf(s.id), isFree: free, conflicts: kinds, distanceKm, rating, ratingCount, jobsThatDay, explanation };
  });
  rows.sort((a, b) => Number(b.isFree) - Number(a.isFree) || (a.distanceKm ?? 99) - (b.distanceKm ?? 99) || (b.rating ?? 0) - (a.rating ?? 0));
  return rows.map((r, i) => ({ rank: i + 1, ...r }));
}


// ───────────── price list and saved addresses ─────────────

const LONG_ITEM = "Deep clean of a three-storey family home including the garage, the roof deck, two pantries, four bathrooms and every window";

/** Price items per service, VAT-exclusive, with the contract's ids. The first item of a service is its base price. */
export function priceItemsFor(serviceId: string): PriceListItem[] {
  const db = getDb();
  const name = db.services.find((s) => s.id === serviceId)?.name ?? "Cleaning";
  return (PRICE_ITEMS[serviceId] ?? []).map(([label, unit], i) => ({
    id: `price-${serviceId}-${i}`,
    serviceId,
    serviceName: name,
    cityId: null,
    kind: i === 0 ? "BASE" : "ADDON",
    name: db.mode === "hostile" && serviceId === "svc-deep" && i === 0 ? LONG_ITEM : label,
    sizeLabel: i === 0 ? (label.match(/up to [^,]+|\d bedrooms?/i)?.[0] ?? null) : null,
    unitPriceMinor: unit,
    currency: "PHP",
  }));
}
const priceItemById = (id: string) => getDb().services.flatMap((s) => priceItemsFor(s.id)).find((p) => p.id === id);

/** Saved addresses are the distinct places this customer has had a job at, newest first (the demo has no address book). */
export function addressesOf(customerId: string): CustomerAddress[] {
  const db = getDb();
  const customer = db.customers.find((c) => c.id === customerId);
  if (!customer) return [];
  const seen = new Set<string>();
  const out: CustomerAddress[] = [];
  for (const job of [...db.jobs].filter((j) => j.customerName === customer.name).sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt))) {
    const a = addressOf(job);
    if (!a.line1 || seen.has(a.line1)) continue;
    seen.add(a.line1);
    out.push({ id: `addr-${customerId}-${out.length}`, cityId: job.cityId, label: out.length === 0 ? "Home" : null, ...a });
  }
  return out;
}

/** Working windows the demo hands out: Monday to Saturday, 8:00 to 17:00 local, for the next 14 days. */
export function demoWorkingWindows(): Array<{ startsAt: string; endsAt: string }> {
  const out: Array<{ startsAt: string; endsAt: string }> = [];
  for (let d = 0; d < 14; d++) {
    const day = new Date();
    day.setDate(day.getDate() + d);
    if (day.getDay() === 0) continue;
    out.push({ startsAt: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 8).toISOString(), endsAt: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 17).toISOString() });
  }
  return out;
}

const withService = (q: MockQuote): Quote => {
  const { serviceId, bookedJobId: _booked, ...rest } = q;
  return { ...rest, service: q.service ?? { id: serviceId, name: getDb().services.find((s) => s.id === serviceId)?.name ?? "Cleaning" } };
};

// ───────────── quotes ─────────────

export function publicOf(q: MockQuote): PublicQuote {
  const db = getDb();
  const expired = q.status === "SENT" && q.validUntil !== null && Date.parse(q.validUntil) < Date.now();
  const status = expired ? "EXPIRED" : q.status;
  const first = (q.customerName.split(" ")[0] ?? q.customerName).trim();
  return {
    status,
    companyName: db.mode === "hostile" ? "Lumbayan Demo Cleaning and Maintenance Services of the Greater Santa Aurelia Metropolitan Area, Incorporated" : db.settings.companyName,
    customerFirstName: first,
    currency: "PHP",
    lines: q.lines.map((l) => ({ description: l.description, qty: l.qty, unitPriceMinor: l.unitPriceMinor, totalMinor: l.totalMinor })),
    subtotalMinor: q.subtotalMinor,
    discountMinor: q.discountMinor,
    taxMinor: q.taxMinor,
    totalMinor: q.totalMinor,
    depositMinor: q.depositMinor,
    balanceMinor: q.balanceMinor,
    vatRateBps: 1200,
    validUntil: q.validUntil,
    sentAt: q.sentAt,
    acceptedAt: q.acceptedAt,
    declinedAt: q.declinedAt,
    canRespond: status === "SENT",
  };
}
const quoteByToken = (token: string | readonly string[] | undefined) => (token ? getP3().quotes.find((q) => q.publicToken === token && q.status !== "DRAFT") : undefined);

async function publicLatency(request: Request) {
  await latency(scenarioOf(request));
  return scenarioOf(request) === "error" ? problem(500, "Something went wrong on our side.") : null;
}

// ───────────── photos ─────────────

const blobs = new Map<string, { type: string; bytes: ArrayBuffer }>();
const PLACEHOLDER = (label: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#dfe4ec"/><path d="M0 230l110-90 80 60 70-50 140 110v40H0z" fill="#c4ccd9"/><circle cx="300" cy="80" r="26" fill="#f2f4f8"/><text x="20" y="40" font-family="sans-serif" font-size="20" fill="#475066">${label}</text></svg>`;

function visibleJob(ctx: Ctx, id: string | readonly string[] | undefined): Job | undefined {
  return isManager(ctx) ? managerJob(ctx, id) : crewJob(ctx, id);
}

export const phase3Handlers = [
  // ─── public quote page: no sign-in ───
  http.get("/api/v1/public/quotes/:token", async ({ request, params }) => {
    const failed = await publicLatency(request);
    if (failed) return failed;
    const q = quoteByToken(params.token);
    return q ? HttpResponse.json(publicOf(q)) : problem(404, "We couldn’t find that quote.");
  }),
  http.post("/api/v1/public/quotes/:token/accept", async ({ request, params }) => {
    const failed = await publicLatency(request);
    if (failed) return failed;
    const q = quoteByToken(params.token);
    if (!q) return problem(404, "We couldn’t find that quote.");
    const input = await body<{ name?: unknown }>(request);
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (name.length < 2 || name.length > 120) return issue(422, "validation_failed", "Type your full name to accept.", { errors: [{ path: "name", message: "Type your full name to accept." }] });
    if (q.status === "ACCEPTED" || q.status === "DECLINED") return issue(409, "quote_already_answered", "This quote has already been answered.");
    if (publicOf(q).status === "EXPIRED") return issue(409, "quote_expired", "This quote has expired.");
    Object.assign(q, { status: "ACCEPTED", acceptedAt: iso(Date.now()), acceptedByName: name });
    saveP3();
    return HttpResponse.json(publicOf(q));
  }),
  http.post("/api/v1/public/quotes/:token/decline", async ({ request, params }) => {
    const failed = await publicLatency(request);
    if (failed) return failed;
    const q = quoteByToken(params.token);
    if (!q) return problem(404, "We couldn’t find that quote.");
    const input = await body<{ reason?: unknown }>(request);
    if (q.status === "ACCEPTED" || q.status === "DECLINED") return issue(409, "quote_already_answered", "This quote has already been answered.");
    if (publicOf(q).status === "EXPIRED") return issue(409, "quote_expired", "This quote has expired.");
    Object.assign(q, { status: "DECLINED", declinedAt: iso(Date.now()), declineReason: typeof input?.reason === "string" && input.reason.trim() ? input.reason.trim().slice(0, 500) : null });
    saveP3();
    return HttpResponse.json(publicOf(q));
  }),

  // ─── quotes for staff ───
  http.get(
    "/api/v1/quotes",
    guarded(["ADMIN", "CITY_MANAGER", "STAFF"], (ctx, request) => {
      if (ctx.scenario === "empty") return HttpResponse.json({ items: [], total: 0 });
      const params = new URL(request.url).searchParams;
      const status = params.get("status");
      const customerId = params.get("customerId");
      const rows = getP3()
        .quotes.filter((q) => inScope(ctx, q.cityId) && (!status || q.status === status) && (!status || status !== "ACCEPTED" || q.bookedJobId === null) && (!customerId || q.customerId === customerId))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return HttpResponse.json({ items: rows.map(withService), total: rows.length });
    }),
  ),
  http.get(
    "/api/v1/price-items",
    guarded(["ADMIN", "CITY_MANAGER", "STAFF"], (ctx, request) => {
      if (ctx.scenario === "empty") return HttpResponse.json([]);
      const serviceId = new URL(request.url).searchParams.get("serviceId");
      return HttpResponse.json(serviceId ? priceItemsFor(serviceId) : getDb().services.flatMap((s) => priceItemsFor(s.id)));
    }),
  ),
  http.get(
    "/api/v1/customers/:id/addresses",
    guarded(MANAGERS, (ctx, _request, params) => {
      const customer = getDb().customers.find((c) => c.id === params.id && inScope(ctx, c.cityId));
      if (!customer) return missing("customer");
      return HttpResponse.json(ctx.scenario === "empty" ? [] : addressesOf(customer.id));
    }),
  ),
  http.post(
    "/api/v1/quotes",
    guarded(["ADMIN", "CITY_MANAGER", "STAFF"], async (ctx, request) => {
      const input = await body<{ customerId?: string; cityId?: string; leadId?: string; serviceId?: string; discountMinor?: number; discountReason?: unknown; addressId?: unknown; lines?: Array<{ priceItemId?: string; qty?: number; description?: string; unitPriceMinor?: number }> }>(request);
      const customer = getDb().customers.find((c) => c.id === input?.customerId && inScope(ctx, c.cityId));
      if (!input || !customer) return missing("customer");
      if (!Array.isArray(input.lines) || input.lines.length === 0) return issue(422, "validation_failed", "Add at least one line.", { errors: [{ path: "lines", message: "Add at least one line." }] });
      const discount = input.discountMinor ?? 0;
      if (ctx.persona.role === "STAFF" && (discount > 0 || input.lines.some((l) => !l.priceItemId))) return issue(403, "quote_needs_manager", "Only a manager can add a custom price or a discount.");
      if (ctx.persona.role === "STAFF" && input.addressId !== undefined) return issue(403, "quote_address_needs_manager", "Only a manager can choose the address on a quote.");
      const reasonText = typeof input.discountReason === "string" ? input.discountReason.trim() : "";
      if (input.discountReason !== undefined && (reasonText.length < 3 || reasonText.length > 500)) return issue(400, "validation_failed", "Say why in 3 to 500 characters.", { errors: [{ path: "discountReason", message: "Say why in 3 to 500 characters." }] });
      const reasonProblem = discountReasonProblem(discount, reasonText);
      if (reasonProblem) return issue(422, reasonProblem, reasonProblem === "discount_reason_required" ? "A discount needs a reason." : "A reason needs a discount.");
      if (typeof input.addressId === "string" && !addressesOf(customer.id).some((a) => a.id === input.addressId)) return issue(422, "address_not_found", "That address is not one of this customer’s saved addresses.");
      const lines: MockQuote["lines"] = [];
      let serviceId = input.serviceId ?? null;
      for (const l of input.lines) {
        const qty = Number(l.qty);
        if (!Number.isInteger(qty) || qty < 1 || qty > 999) return issue(422, "validation_failed", "Each quantity is a whole number from 1 to 999.");
        const item = l.priceItemId ? priceItemById(l.priceItemId) : undefined;
        if (l.priceItemId && !item) return issue(422, "validation_failed", "That price is no longer on the list.");
        if (item) {
          serviceId ??= item.serviceId;
          if (item.serviceId !== serviceId) return issue(422, "price_item_other_service", "One of the prices belongs to a different type of cleaning.");
        }
        const unit = item?.unitPriceMinor ?? Number(l.unitPriceMinor);
        lines.push({ priceItemId: item?.id ?? null, description: item?.name ?? String(l.description ?? "Custom"), qty, unitPriceMinor: unit, totalMinor: unit * qty });
      }
      if (input.serviceId && !lines.some((l) => l.priceItemId)) return issue(422, "quote_service_needs_price_item", "A quote for a type of cleaning needs at least one price-list item.");
      const sub = lines.reduce((a, l) => a + l.totalMinor, 0);
      if (discount > sub) return issue(422, "validation_failed", "The discount can’t be more than the quote.", { errors: [{ path: "discountMinor", message: "The discount can’t be more than the quote." }] });
      const m = computeQuoteMoney({ lines, discountMinor: discount });
      const p3 = getP3();
      const quote: MockQuote = {
        id: uid("quote"),
        status: "DRAFT",
        cityId: customer.cityId,
        customerId: customer.id,
        customerName: customer.name,
        leadId: input.leadId ?? null,
        currency: "PHP",
        lines,
        subtotalMinor: m.subtotalMinor,
        discountMinor: m.discountMinor,
        discountReason: discount > 0 ? reasonText : null,
        addressId: typeof input.addressId === "string" ? input.addressId : null,
        taxMinor: m.taxMinor,
        totalMinor: m.totalMinor,
        depositMinor: m.depositMinor,
        balanceMinor: m.balanceMinor,
        publicToken: null,
        validUntil: null,
        sentAt: null,
        acceptedAt: null,
        acceptedByName: null,
        declinedAt: null,
        declineReason: null,
        createdAt: iso(Date.now()),
        service: serviceId ? { id: serviceId, name: serviceName(serviceId) } : null,
        serviceId: serviceId ?? "",
        bookedJobId: null,
      };
      p3.quotes.unshift(quote);
      saveP3();
      return HttpResponse.json(withService(quote), { status: 201 });
    }),
  ),
  http.post(
    "/api/v1/quotes/:id/send",
    guarded(["ADMIN", "CITY_MANAGER", "STAFF"], async (ctx, request, params) => {
      const quote = getP3().quotes.find((q) => q.id === params.id && inScope(ctx, q.cityId));
      if (!quote) return missing("quote");
      const input = await body<{ validDays?: number }>(request);
      const days = input?.validDays ?? 14;
      if (!Number.isInteger(days) || days < 1 || days > 60) return issue(422, "validation_failed", "A quote stays open for 1 to 60 days.");
      if (quote.status !== "DRAFT") return issue(409, "quote_invalid_transition", "This quote can’t be changed any more.");
      Object.assign(quote, { status: "SENT", sentAt: iso(Date.now()), validUntil: iso(Date.now() + days * DAY), publicToken: `demo-${uid("q")}` });
      saveP3();
      return HttpResponse.json(withService(quote));
    }),
  ),

  // ─── booking ───
  http.post(
    "/api/v1/bookings",
    guarded(MANAGERS, async (ctx, request) => {
      const input = await body<{
        quoteId?: string;
        address?: { line1?: string; postcode?: string; accessNotes?: string; contactName?: string };
        addressId?: string;
        serviceId?: string;
        startsAt?: string;
        endsAt?: string;
        crewUserIds?: string[];
        allowOutsideArea?: boolean;
        override?: { reason?: unknown };
      }>(request);
      if (!input?.quoteId || !input.startsAt) return issue(422, "validation_failed", "Choose a quote and a start time.");
      const p3 = getP3();
      const quote = p3.quotes.find((q) => q.id === input.quoteId && inScope(ctx, q.cityId));
      if (!quote) return missing("quote");
      if (quote.bookedJobId) return issue(409, "booking_exists", "This quote is already booked.");
      if (quote.status !== "ACCEPTED") return issue(409, "quote_not_accepted", "A booking needs an accepted quote.");
      if (input.addressId && input.address) return issue(422, "validation_failed", "Send addressId or address, not both.");
      const wanted = input.addressId ?? (input.address ? undefined : (quote.addressId ?? undefined));
      if (!input.address && !wanted) return issue(422, "address_required", "This quote has no address yet. Pick a saved address or type one.");
      const saved = wanted ? addressesOf(quote.customerId).find((a) => a.id === wanted) : undefined;
      if (wanted && !saved) return issue(422, "validation_failed", "That saved address belongs to someone else or was removed.");
      const line1 = (saved ? saved.line1 : input.address?.line1)?.trim();
      const postcode = (saved ? saved.postcode : input.address?.postcode)?.trim();
      if (!line1 || !postcode) return issue(422, "validation_failed", "Enter the street address and the postcode.", { errors: [{ path: "address", message: "Enter the street address and the postcode." }] });
      const serviceId = input.serviceId ?? quote.serviceId;
      const start = Date.parse(input.startsAt);
      const end = input.endsAt ? Date.parse(input.endsAt) : start + 2 * 3_600_000;
      if (!(end > start) || end - start > 12 * 3_600_000) return issue(422, "validation_failed", "The end must be after the start, within 12 hours.");
      const crew = input.crewUserIds ?? [];
      const db = getDb();
      for (const id of crew) {
        const p = db.staff.find((s) => s.id === id);
        if (!p || !p.active || p.cityId !== quote.cityId || !p.serviceIds.includes(serviceId)) return issue(422, "crew_not_eligible", "That person can’t take this job.");
      }
      const outside = !postcode.startsWith(PREFIX[quote.cityId] ?? "10");
      if (outside && !input.allowOutsideArea) return issue(422, "outside_service_area", "That address is outside the service area for this cleaning.");
      const blocked = guardSchedule(ctx, crew, start, end, input.override, undefined, () => null);
      if (blocked) return blocked;
      const job: Job = {
        id: uid("job"),
        reference: `JB-${1040 + db.jobs.length}`,
        customerName: quote.customerName,
        address: [line1, postcode].join(", "),
        cityId: quote.cityId,
        serviceId,
        status: "SCHEDULED",
        assigneeId: crew[0] ?? "",
        startsAt: iso(start),
        endsAt: iso(end),
        priceMinor: quote.totalMinor,
      };
      db.jobs.push(job);
      ensureJob(job);
      p3.extraCrew[job.id] = crew.slice(1);
      if (input.override) {
        const reason = String((input.override as { reason?: unknown }).reason ?? "");
        for (const c of new Map(findConflicts(crew, start, end, job.id).map((x) => [x.userId, x])).values()) (p3.overrides[job.id] ??= []).push({ userId: c.userId, userName: c.userName, reason, actorName: ctx.persona.name, at: iso(Date.now()) });
      }
      quote.bookedJobId = job.id;
      save();
      saveP3();
      return HttpResponse.json({ bookingId: `booking-${job.id}`, status: "CONFIRMED", job: detailOf(job, ctx.persona.id), warnings: outside ? ["This address is outside the usual service area. You booked it on purpose."] : [] }, { status: 201 });
    }),
  ),

  // ─── schedule helpers ───
  http.get(
    "/api/v1/schedule/check",
    guarded(MANAGERS, (_ctx, request) => {
      const q = new URL(request.url).searchParams;
      const userIds = (q.get("userIds") ?? "").split(",").filter(Boolean);
      const start = Date.parse(q.get("startsAt") ?? "");
      const end = Date.parse(q.get("endsAt") ?? "");
      if (!userIds.length || !(end > start)) return issue(422, "validation_failed", "Choose people and a time.");
      const conflicts = findConflicts(userIds, start, end, q.get("excludeJobId") ?? undefined);
      return HttpResponse.json({ free: userIds.filter((id) => !conflicts.some((c) => c.userId === id)), conflicts, outsideServiceArea: null, travelBufferMin: TRAVEL_BUFFER_MIN });
    }),
  ),
  http.get(
    "/api/v1/schedule/crew-suggestions",
    guarded(MANAGERS, (ctx, request) => {
      if (ctx.scenario === "empty") return HttpResponse.json([]);
      const q = new URL(request.url).searchParams;
      const cityId = q.get("cityId") ?? "";
      const start = Date.parse(q.get("startsAt") ?? "");
      const end = Date.parse(q.get("endsAt") ?? "");
      if (!(end > start) || (ctx.persona.cityId && ctx.persona.cityId !== cityId)) return issue(422, "validation_failed", "Choose a city and a time.");
      return HttpResponse.json(suggestCrew(cityId, q.get("serviceId") ?? "", start, end, q.get("excludeJobId") ?? undefined).slice(0, Number(q.get("limit")) || 8));
    }),
  ),

  // ─── jobs for managers ───
  http.get(
    "/api/v1/jobs",
    guarded(MANAGERS, (ctx, request) => {
      if (ctx.scenario === "empty") return HttpResponse.json({ items: [], total: 0 });
      const q = new URL(request.url).searchParams;
      const from = q.get("from");
      const to = q.get("to");
      const rows = getDb()
        .jobs.filter((j) => inScope(ctx, j.cityId) && (!from || j.startsAt >= from) && (!to || j.startsAt < to))
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
        .map(summaryOf);
      const page = Math.max(1, Number(q.get("page")) || 1);
      const size = Math.min(100, Math.max(1, Number(q.get("pageSize")) || 50));
      return HttpResponse.json({ items: rows.slice((page - 1) * size, page * size), total: rows.length });
    }),
  ),
  http.get(
    "/api/v1/jobs/:id",
    guarded(MANAGERS, (ctx, _r, params) => {
      const job = managerJob(ctx, params.id);
      return job ? HttpResponse.json(detailOf(job, ctx.persona.id)) : missing("job");
    }),
  ),
  http.post(
    "/api/v1/jobs/:id/reschedule",
    guarded(MANAGERS, async (ctx, request, params) => {
      const job = managerJob(ctx, params.id);
      if (!job) return missing("job");
      const input = await body<{ startsAt?: string; endsAt?: string; override?: { reason?: unknown } }>(request);
      const start = Date.parse(input?.startsAt ?? "");
      const end = Date.parse(input?.endsAt ?? "");
      if (!(end > start)) return issue(422, "validation_failed", "The end must be after the start.");
      if (end - start > 12 * 3_600_000) return issue(422, "validation_failed", "A job is at most 12 hours.");
      if (job.status !== "SCHEDULED" && job.status !== "IN_PROGRESS") return issue(409, "job_closed", "That job is finished or cancelled.");
      const blocked = guardSchedule(ctx, crewOf(job), start, end, input?.override, job.id, () => job.id);
      if (blocked) return blocked;
      Object.assign(job, { startsAt: iso(start), endsAt: iso(end) });
      save();
      saveP3();
      return HttpResponse.json(detailOf(job, ctx.persona.id));
    }),
  ),
  http.post(
    "/api/v1/jobs/:id/assignments",
    guarded(MANAGERS, async (ctx, request, params) => {
      const job = managerJob(ctx, params.id);
      if (!job) return missing("job");
      const input = await body<{ userId?: string; isLead?: boolean; override?: { reason?: unknown } }>(request);
      const person = getDb().staff.find((s) => s.id === input?.userId);
      if (!person || !person.active || person.cityId !== job.cityId || !person.serviceIds.includes(job.serviceId)) return issue(422, "crew_not_eligible", "That person can’t take this job.");
      const blocked = guardSchedule(ctx, [person.id], Date.parse(job.startsAt), Date.parse(job.endsAt), input?.override, job.id, () => job.id);
      if (blocked) return blocked;
      const p3 = getP3();
      if (input?.isLead || !job.assigneeId) {
        if (job.assigneeId && job.assigneeId !== person.id) p3.extraCrew[job.id] = [...new Set([job.assigneeId, ...(p3.extraCrew[job.id] ?? [])])];
        p3.extraCrew[job.id] = (p3.extraCrew[job.id] ?? []).filter((id) => id !== person.id);
        job.assigneeId = person.id;
      } else if (!crewOf(job).includes(person.id)) {
        p3.extraCrew[job.id] = [...(p3.extraCrew[job.id] ?? []), person.id];
      }
      save();
      saveP3();
      return HttpResponse.json(detailOf(job, ctx.persona.id));
    }),
  ),
  http.post(
    "/api/v1/jobs/:id/reassign",
    guarded(MANAGERS, async (ctx, request, params) => {
      const job = managerJob(ctx, params.id);
      if (!job) return missing("job");
      const input = await body<{ fromUserId?: string; toUserId?: string; override?: { reason?: unknown } }>(request);
      const crew = crewOf(job);
      if (!input?.fromUserId || !input.toUserId || input.fromUserId === input.toUserId || !crew.includes(input.fromUserId) || crew.includes(input.toUserId)) {
        return issue(422, "reassign_invalid", "That change doesn’t fit the job any more.");
      }
      const person = getDb().staff.find((s) => s.id === input.toUserId);
      if (!person || !person.active || person.cityId !== job.cityId || !person.serviceIds.includes(job.serviceId)) return issue(422, "crew_not_eligible", "That person can’t take this job.");
      // Only the new person is checked: the old one is leaving, and the others stay where they are.
      const blocked = guardSchedule(ctx, [person.id], Date.parse(job.startsAt), Date.parse(job.endsAt), input.override, job.id, () => job.id);
      if (blocked) return blocked;
      const p3 = getP3();
      if (job.assigneeId === input.fromUserId) job.assigneeId = person.id;
      else p3.extraCrew[job.id] = (p3.extraCrew[job.id] ?? []).map((id) => (id === input.fromUserId ? person.id : id));
      save();
      saveP3();
      return HttpResponse.json(detailOf(job, ctx.persona.id));
    }),
  ),
  http.delete(
    "/api/v1/jobs/:id/assignments/:userId",
    guarded(MANAGERS, (ctx, _r, params) => {
      const job = managerJob(ctx, params.id);
      if (!job || !crewOf(job).includes(String(params.userId))) return missing("job or person");
      const p3 = getP3();
      p3.extraCrew[job.id] = (p3.extraCrew[job.id] ?? []).filter((id) => id !== params.userId);
      if (job.assigneeId === params.userId) {
        const [next, ...rest] = p3.extraCrew[job.id] ?? [];
        job.assigneeId = next ?? "";
        p3.extraCrew[job.id] = rest;
      }
      save();
      saveP3();
      return HttpResponse.json(detailOf(job, ctx.persona.id));
    }),
  ),
  http.post(
    "/api/v1/jobs/:id/transition",
    guarded(MANAGERS, async (ctx, request, params) => {
      const job = managerJob(ctx, params.id);
      if (!job) return missing("job");
      const input = await body<{ to?: string }>(request);
      if (input?.to !== "IN_PROGRESS" && input?.to !== "DONE") return issue(422, "validation_failed", "Choose a step.");
      const blocked = gate(job, input.to);
      if (blocked) return blocked;
      move(job, input.to, ctx.persona);
      return HttpResponse.json(detailOf(job, ctx.persona.id));
    }),
  ),
  http.post(
    "/api/v1/jobs/:id/cancel",
    guarded(MANAGERS, async (ctx, request, params) => {
      const job = managerJob(ctx, params.id);
      if (!job) return missing("job");
      const input = await body<{ reason?: string }>(request);
      if ((input?.reason ?? "").trim().length < 3) return issue(422, "validation_failed", "Say why in at least 3 characters.");
      if (job.status === "DONE" || job.status === "PAID" || job.status === "CANCELLED") return issue(409, "job_closed", "That job is finished or cancelled.");
      move(job, "CANCELLED", ctx.persona);
      return HttpResponse.json(detailOf(job, ctx.persona.id));
    }),
  ),
  http.post(
    "/api/v1/jobs/:id/reopen",
    guarded(MANAGERS, async (ctx, _r, params) => {
      const job = managerJob(ctx, params.id);
      if (!job) return missing("job");
      const input = await body<{ reason?: unknown; override?: { reason?: unknown } }>(_r);
      const reason = typeof input?.reason === "string" ? input.reason : "";
      if (reason.includes("\u0000")) return issue(400, "validation_failed", "Text cannot contain a NUL character.");
      if (reason.trim().length < 3 || reason.trim().length > 500) return issue(422, "validation_failed", "Say why in 3 to 500 characters.");
      if (job.status !== "DONE") return issue(409, "job_invalid_transition", "Only a finished job can be reopened.");
      // The crew must still be free for the job's own time. Checked after the status, like the API; a manager repeats with `override`.
      const blocked = guardSchedule(ctx, crewOf(job), Date.parse(job.startsAt), Date.parse(job.endsAt), input?.override, job.id, () => job.id);
      if (blocked) return blocked;
      move(job, "IN_PROGRESS", ctx.persona);
      return HttpResponse.json(detailOf(job, ctx.persona.id));
    }),
  ),

  // ─── the crew app ───
  http.get(
    "/api/v1/crew/jobs/today",
    guarded(CREW, (ctx) => {
      if (ctx.scenario === "empty") return HttpResponse.json([]);
      const from = new Date().setHours(0, 0, 0, 0);
      return HttpResponse.json(getDb().jobs.filter((j) => crewOf(j).includes(ctx.persona.id) && Date.parse(j.startsAt) >= from && Date.parse(j.startsAt) < from + DAY).sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map(crewViewOf));
    }),
  ),
  http.get(
    "/api/v1/crew/jobs",
    guarded(CREW, (ctx, request) => {
      if (ctx.scenario === "empty") return HttpResponse.json([]);
      const q = new URL(request.url).searchParams;
      const today = new Date().setHours(0, 0, 0, 0);
      const from = q.get("from") ?? iso(today);
      const to = q.get("to") ?? iso(today + DAY);
      return HttpResponse.json(getDb().jobs.filter((j) => crewOf(j).includes(ctx.persona.id) && j.startsAt >= from && j.startsAt < to).sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map(crewViewOf));
    }),
  ),
  http.get(
    "/api/v1/crew/jobs/:id",
    guarded(CREW, (ctx, _r, params) => {
      const job = crewJob(ctx, params.id);
      return job ? HttpResponse.json(crewDetailOf(job, ctx.persona.id)) : missing("job");
    }),
  ),
  http.post(
    "/api/v1/crew/jobs/:id/start",
    guarded(CREW, (ctx, _r, params) => {
      const job = crewJob(ctx, params.id);
      if (!job) return missing("job");
      const blocked = gate(job, "IN_PROGRESS");
      if (blocked) return blocked;
      move(job, "IN_PROGRESS", ctx.persona);
      return HttpResponse.json(crewDetailOf(job, ctx.persona.id));
    }),
  ),
  http.post(
    "/api/v1/crew/jobs/:id/finish",
    guarded(CREW, (ctx, _r, params) => {
      const job = crewJob(ctx, params.id);
      if (!job) return missing("job");
      const blocked = gate(job, "DONE");
      if (blocked) return blocked;
      move(job, "DONE", ctx.persona);
      return HttpResponse.json(crewDetailOf(job, ctx.persona.id));
    }),
  ),
  http.patch(
    "/api/v1/crew/jobs/:id/checklist/:itemId",
    guarded(CREW, async (ctx, request, params) => {
      const job = crewJob(ctx, params.id);
      const item = job ? getP3().checklists[job.id]?.find((i) => i.id === params.itemId) : undefined;
      if (!job || !item) return missing("job or step");
      if (job.status === "DONE" || job.status === "PAID" || job.status === "CANCELLED") return issue(409, "job_closed", "That job is finished or cancelled.");
      const input = await body<{ done?: boolean }>(request);
      if (typeof input?.done !== "boolean") return issue(422, "validation_failed", "Tick or clear the step.");
      item.done = input.done;
      item.doneAt = input.done ? iso(Date.now()) : null;
      saveP3();
      return HttpResponse.json(crewDetailOf(job, ctx.persona.id));
    }),
  ),
  http.put(
    "/api/v1/crew/jobs/:id/notes",
    guarded(CREW, async (ctx, request, params) => {
      const job = crewJob(ctx, params.id);
      if (!job) return missing("job");
      if (job.status === "DONE" || job.status === "PAID" || job.status === "CANCELLED") return issue(409, "job_closed", "That job is finished or cancelled.");
      const input = await body<{ notes?: string }>(request);
      const text = (input?.notes ?? "").trim();
      if (text.length > 2000) return issue(422, "validation_failed", "Keep the note under 2000 characters.");
      const p3 = getP3();
      if (text) p3.notes[job.id] = text;
      else delete p3.notes[job.id];
      saveP3();
      return HttpResponse.json(crewDetailOf(job, ctx.persona.id));
    }),
  ),

  // ─── photos: announce, PUT bytes, confirm, signed link ───
  http.get(
    "/api/v1/jobs/:jobId/photos",
    guarded(ALL, (ctx, _r, params) => {
      const job = visibleJob(ctx, params.jobId);
      return job ? HttpResponse.json((getP3().photos[job.id] ?? []).map((p) => photoMeta(p, ctx.persona.id))) : missing("job");
    }),
  ),
  http.post(
    "/api/v1/jobs/:jobId/photos",
    guarded(ALL, async (ctx, request, params) => {
      const job = visibleJob(ctx, params.jobId);
      if (!job) return missing("job");
      const input = await body<{ kind?: "BEFORE" | "AFTER"; mimeType?: string; sizeBytes?: number; caption?: string }>(request);
      if (!input || (input.kind !== "BEFORE" && input.kind !== "AFTER")) return issue(422, "validation_failed", "Say if it is a before or an after photo.");
      if (!input.mimeType || !(PHOTO_MIME_TYPES as readonly string[]).includes(input.mimeType)) return issue(422, "photo_type_not_allowed", "File type is not on the allow-list.");
      if (!input.sizeBytes || input.sizeBytes < 1 || input.sizeBytes > PHOTO_MAX_BYTES) return issue(422, "photo_too_large", "File is empty or larger than 10 MiB.");
      if (job.status === "DONE" || job.status === "PAID" || job.status === "CANCELLED") return issue(409, "job_closed", "That job is finished or cancelled.");
      const list = (getP3().photos[job.id] ??= []);
      if (list.length >= PHOTO_MAX_PER_JOB) return issue(409, "photo_limit_reached", "A job holds at most 40 photos.");
      const photo: MockPhoto = { id: uid("photo"), kind: input.kind, status: "PENDING", mimeType: input.mimeType, sizeBytes: input.sizeBytes, caption: input.caption?.trim() || null, createdAt: iso(Date.now()), byUserId: ctx.persona.id, token: uid("put") };
      list.push(photo);
      saveP3();
      return HttpResponse.json(
        { photo: photoMeta(photo, ctx.persona.id), upload: { method: "PUT", url: `/api/v1/storage/local/${photo.token}`, headers: { "content-type": input.mimeType }, expiresAt: iso(Date.now() + 5 * 60_000), maxBytes: PHOTO_MAX_BYTES } },
        { status: 201 },
      );
    }),
  ),
  http.put("/api/v1/storage/local/:token", async ({ request, params }) => {
    await delay(300);
    const photo = Object.values(getP3().photos).flat().find((p) => p.token === params.token);
    if (!photo) return problem(403, "This upload link is not valid.");
    const bytes = await request.arrayBuffer();
    blobs.set(photo.id, { type: request.headers.get("content-type") ?? photo.mimeType, bytes });
    return new HttpResponse(null, { status: 200 });
  }),
  http.get("/api/v1/storage/local/:token", ({ params }) => {
    const photo = Object.values(getP3().photos).flat().find((p) => p.token === params.token || `view-${p.id}` === params.token);
    const stored = photo ? blobs.get(photo.id) : undefined;
    // Bytes only live in memory in the demo: after a reload, a stand-in picture is drawn.
    return stored ? new HttpResponse(stored.bytes, { headers: { "content-type": stored.type } }) : new HttpResponse(PLACEHOLDER(photo?.kind === "AFTER" ? "After" : "Before"), { headers: { "content-type": "image/svg+xml" } });
  }),
  http.post(
    "/api/v1/jobs/:jobId/photos/:photoId/confirm",
    guarded(ALL, (ctx, _r, params) => {
      const job = visibleJob(ctx, params.jobId);
      const photo = job ? getP3().photos[job.id]?.find((p) => p.id === params.photoId && p.byUserId === ctx.persona.id) : undefined;
      if (!photo) return missing("photo");
      if (!blobs.has(photo.id)) return issue(409, "photo_not_uploaded", "No file was found for this photo.");
      photo.status = "READY";
      saveP3();
      return HttpResponse.json(photoMeta(photo, ctx.persona.id));
    }),
  ),
  http.get(
    "/api/v1/jobs/:jobId/photos/:photoId/url",
    guarded(ALL, (ctx, _r, params) => {
      const job = visibleJob(ctx, params.jobId);
      const photo = job ? getP3().photos[job.id]?.find((p) => p.id === params.photoId && p.status === "READY") : undefined;
      return photo ? HttpResponse.json({ url: `/api/v1/storage/local/view-${photo.id}`, expiresAt: iso(Date.now() + 5 * 60_000) }) : missing("photo");
    }),
  ),
];

