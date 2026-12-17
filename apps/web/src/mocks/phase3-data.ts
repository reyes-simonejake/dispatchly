/**
 * Demo state for Phase 3 (quotes, checklists, photos, time off, job history). It sits beside the legacy mock database and reads the
 * same jobs, so the dashboard and the new screens always agree. Persisted in localStorage like the main mock; never in a real build.
 */
import { computeQuoteMoney, type JobChecklistItem, type JobStatus, type Quote } from "@dispatchly/shared";
import type { Job } from "@/api/types";
import { getDb } from "./db";
import type { MockDb } from "./fixtures";

const KEY = "dispatchly.mock-p3.v1";
const MIN = 60_000;

export interface MockPhoto {
  id: string;
  kind: "BEFORE" | "AFTER";
  status: "PENDING" | "READY";
  mimeType: string;
  sizeBytes: number;
  caption: string | null;
  createdAt: string;
  byUserId: string;
  /** Upload token: the address the bytes were PUT to. */
  token: string;
}
export interface MockEvent {
  id: string;
  from: JobStatus | null;
  to: JobStatus;
  at: string;
  actorId: string | null;
  actorName: string | null;
}
export type MockQuote = Quote & { serviceId: string; bookedJobId: string | null };

export interface P3State {
  stamp: string;
  checklists: Record<string, JobChecklistItem[]>;
  photos: Record<string, MockPhoto[]>;
  events: Record<string, MockEvent[]>;
  overrides: Record<string, Array<{ userId: string; userName: string; reason: string; actorName: string; at: string }>>;
  notes: Record<string, string>;
  extraCrew: Record<string, string[]>;
  timeOff: Array<{ id: string; userId: string; startsAt: string; endsAt: string }>;
  quotes: MockQuote[];
}

export const TRAVEL_BUFFER_MIN = 30;

const TEMPLATES: Record<string, Array<[label: string, required: boolean]>> = {
  default: [
    ["Kitchen surfaces and sink", true],
    ["Bathrooms and toilets", true],
    ["Floors vacuumed and mopped", true],
    ["Bins emptied", true],
    ["Windows and doors locked, keys returned", true],
    ["Photo of the finished kitchen", false],
  ],
  "svc-office": [
    ["Desks and shared surfaces wiped", true],
    ["Meeting rooms reset", true],
    ["Pantry and sink", true],
    ["Floors vacuumed and mopped", true],
    ["Bins emptied and liners replaced", false],
    ["Alarm set, doors locked", true],
  ],
  "svc-window": [
    ["Glass cleaned inside", true],
    ["Glass cleaned outside", true],
    ["Frames and sills wiped", false],
    ["Floor protected, then cleared", true],
  ],
};

export const PRICE_ITEMS: Record<string, Array<[string, number]>> = {
  "svc-regular": [["Regular clean, up to 2 bedrooms", 165_000], ["Inside the fridge", 45_000]],
  "svc-deep": [["Deep clean, up to 3 bedrooms", 485_000], ["Oven and stove degrease", 90_000]],
  "svc-tenancy": [["End of tenancy clean, 2 bedrooms", 840_000], ["Carpet shampoo, per room", 120_000]],
  "svc-office": [["Office clean, up to 80 sqm", 620_000]],
  "svc-carpet": [["Carpet care, living area", 260_000]],
  "svc-window": [["Window clean, up to 10 panes", 180_000]],
};

const LONG_LINE = "Deep clean of a three-storey family home including the garage, the roof deck, two pantries, four bathrooms and every window";

export const checklistFor = (jobId: string, serviceId: string, status: JobStatus, at: string): JobChecklistItem[] => {
  const tpl = TEMPLATES[serviceId] ?? TEMPLATES.default ?? [];
  return tpl.map(([label, required], i) => {
    const done = status === "DONE" || status === "PAID" || (status === "IN_PROGRESS" && i < Math.max(1, Math.floor(tpl.length / 2)));
    return { id: `${jobId}-c${i + 1}`, label, sort: i + 1, required, done, doneAt: done ? at : null };
  });
};

function eventsFor(job: Job): MockEvent[] {
  const start = Date.parse(job.startsAt);
  const mk = (n: number, from: JobStatus | null, to: JobStatus, at: number): MockEvent => ({ id: `${job.id}-e${n}`, from, to, at: new Date(at).toISOString(), actorId: null, actorName: null });
  const out = [mk(1, null, "SCHEDULED", start - 2 * 86_400_000)];
  if (job.status !== "SCHEDULED" && job.status !== "CANCELLED") out.push(mk(2, "SCHEDULED", "IN_PROGRESS", start));
  if (job.status === "DONE" || job.status === "PAID") out.push(mk(3, "IN_PROGRESS", "DONE", Date.parse(job.endsAt)));
  if (job.status === "PAID") out.push(mk(4, "DONE", "PAID", Date.parse(job.endsAt) + 86_400_000));
  if (job.status === "CANCELLED") out.push(mk(2, "SCHEDULED", "CANCELLED", start - 86_400_000));
  return out;
}

function seedQuotes(db: MockDb): MockQuote[] {
  if (db.customers.length === 0) return [];
  const now = Date.now();
  const iso = (days: number) => new Date(now + days * 86_400_000).toISOString();
  const hostile = db.mode === "hostile";
  const build = (n: number, customerIndex: number, serviceId: string, status: MockQuote["status"], opts: { token?: string; validDays?: number; accepted?: string; declined?: string; discount?: number } = {}): MockQuote | null => {
    const c = db.customers[customerIndex];
    if (!c) return null;
    const items = PRICE_ITEMS[serviceId] ?? PRICE_ITEMS["svc-regular"] ?? [];
    const lines = items.map(([description, unit], i) => {
      const qty = i === 0 ? 1 : 2;
      return { priceItemId: `price-${serviceId}-${i}`, description: hostile && n === 1 && i === 0 ? LONG_LINE : description, qty, unitPriceMinor: unit, totalMinor: unit * qty };
    });
    const m = computeQuoteMoney({ lines, discountMinor: opts.discount ?? 0 });
    return {
      id: `quote-${n}`,
      status,
      cityId: c.cityId,
      customerId: c.id,
      customerName: c.name,
      leadId: null,
      currency: "PHP",
      lines,
      subtotalMinor: m.subtotalMinor,
      discountMinor: m.discountMinor,
      discountReason: m.discountMinor > 0 ? "Loyal customer, third clean this year" : null,
      addressId: null,
      taxMinor: m.taxMinor,
      totalMinor: m.totalMinor,
      depositMinor: m.depositMinor,
      balanceMinor: m.balanceMinor,
      publicToken: status === "DRAFT" ? null : (opts.token ?? `demo-quote-${n}`),
      validUntil: status === "DRAFT" ? null : iso(opts.validDays ?? 14),
      sentAt: status === "DRAFT" ? null : iso(-5),
      acceptedAt: status === "ACCEPTED" ? (opts.accepted ?? iso(-1)) : null,
      acceptedByName: status === "ACCEPTED" ? c.name : null,
      declinedAt: status === "DECLINED" ? (opts.declined ?? iso(-2)) : null,
      declineReason: status === "DECLINED" ? "We found a cheaper offer." : null,
      createdAt: iso(-6),
      service: { id: serviceId, name: db.services.find((x) => x.id === serviceId)?.name ?? "Cleaning" },
      serviceId,
      bookedJobId: null,
    };
  };
  return [
    build(1, 0, "svc-deep", "ACCEPTED", { token: "demo-accepted" }),
    build(2, 3, "svc-regular", "ACCEPTED"),
    build(3, 4, "svc-office", "ACCEPTED", { discount: 50_000 }),
    build(4, 6, "svc-deep", "SENT", { token: "demo-open", validDays: 9 }),
    build(5, 7, "svc-tenancy", "SENT", { token: "demo-expired", validDays: -3 }),
    build(6, 8, "svc-window", "DECLINED", { token: "demo-declined" }),
    build(7, 9, "svc-carpet", "DRAFT"),
  ].filter((q): q is MockQuote => q !== null);
}

function seed(db: MockDb, stamp: string): P3State {
  const checklists: P3State["checklists"] = {};
  const events: P3State["events"] = {};
  for (const j of db.jobs) {
    checklists[j.id] = checklistFor(j.id, j.serviceId, j.status, j.startsAt);
    events[j.id] = eventsFor(j);
  }
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const at = (h: number) => new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), h).toISOString();
  return {
    stamp,
    checklists,
    photos: {},
    events,
    overrides: {},
    notes: {},
    extraCrew: {},
    // One cleaner has tomorrow off, so dragging a job onto them shows a time-off conflict.
    timeOff: db.staff.some((s) => s.id === "usr-jonah") ? [{ id: "off-1", userId: "usr-jonah", startsAt: at(8), endsAt: at(18) }] : [],
    quotes: seedQuotes(db),
  };
}

let cache: P3State | null = null;
const stampOf = (db: MockDb) => `${db.seededOn}|${db.mode ?? "normal"}`;

export function getP3(): P3State {
  const db = getDb();
  if (cache && cache.stamp === stampOf(db)) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    const stored = raw ? (JSON.parse(raw) as P3State) : null;
    if (stored && stored.stamp === stampOf(db)) {
      cache = stored;
      return cache;
    }
  } catch {
    // A bad copy reseeds below.
  }
  cache = seed(db, stampOf(db));
  saveP3();
  return cache;
}

export function saveP3(): void {
  if (cache) localStorage.setItem(KEY, JSON.stringify(cache));
}

export function resetP3(): void {
  cache = null;
  localStorage.removeItem(KEY);
}

/** Make sure a job created at runtime has a checklist and history. */
export function ensureJob(job: Job): void {
  const p3 = getP3();
  p3.checklists[job.id] ??= checklistFor(job.id, job.serviceId, job.status, job.startsAt);
  p3.events[job.id] ??= eventsFor(job);
}

export const minutes = (n: number) => n * MIN;
