/**
 * The demo's facts behind the reports: which ad each job came from, what each ad cost per day, and when work started.
 * All of it is worked out from the demo records with fixed rules (no randomness), so every screen agrees. Ad costs that
 * were imported are the only thing stored.
 */
import type { LeadChannel } from "@dispatchly/shared";
import { addDays, reportToday } from "@/lib/insight-period";
import { getDb } from "./db";
import type { MockDb } from "./fixtures";
import { getP3 } from "./phase3-data";

export interface DemoCampaign {
  id: string;
  name: string;
  /** The `utm_campaign` in its ad links, which is what an import file names. */
  utm: string;
  channel: LeadChannel;
  /** null = runs for the whole company. */
  cityId: string | null;
}

const MOVE_OUT_CITY = "city-santa-aurelia";

export const CAMPAIGNS: readonly DemoCampaign[] = [
  { id: "cmp-deep", name: "Deep clean, spring", utm: "deep-clean-spring", channel: "GOOGLE_ADS", cityId: null },
  { id: "cmp-tenancy", name: "End of tenancy, search", utm: "end-of-tenancy-search", channel: "GOOGLE_ADS", cityId: null },
  { id: "cmp-move-out", name: "Move-out offer", utm: "move-out-offer", channel: "META_ADS", cityId: MOVE_OUT_CITY },
  { id: "cmp-office", name: "Office reopening", utm: "office-reopening", channel: "META_ADS", cityId: null },
  { id: "cmp-referral", name: "Refer a neighbour", utm: "refer-a-neighbour", channel: "REFERRAL", cityId: null },
];

/** A small, stable hash (FNV-1a), for choices that must not change between reloads. */
export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export interface Source {
  channel: LeadChannel;
  campaignId: string | null;
}

const campaignById = new Map(CAMPAIGNS.map((c) => [c.id, c]));
const campaignByName = new Map(CAMPAIGNS.map((c) => [c.name, c]));

/** A city's own ad only reaches that city; anywhere else the company-wide one from the same platform did. */
const inCity = (c: DemoCampaign, cityId: string): DemoCampaign => (c.cityId === null || c.cityId === cityId ? c : (campaignById.get("cmp-office") as DemoCampaign));

export function leadSource(source: { channel: LeadChannel; campaign?: string }, cityId: string): Source {
  const named = source.campaign ? campaignByName.get(source.campaign) : undefined;
  const campaign = named ? inCity(named, cityId) : undefined;
  return { channel: campaign?.channel ?? source.channel, campaignId: campaign?.id ?? null };
}

/** How a customer first found the company, which every later job of theirs is credited to. */
export function customerSource(customerName: string, serviceId: string, cityId: string): Source {
  const roll = hash(customerName) % 100;
  const ad = (id: string): Source => {
    const c = inCity(campaignById.get(id) as DemoCampaign, cityId);
    return { channel: c.channel, campaignId: c.id };
  };
  if (roll < 24) return ad(serviceId === "svc-tenancy" ? "cmp-tenancy" : "cmp-deep");
  if (roll < 30) return ad("cmp-tenancy");
  if (roll < 40) return ad("cmp-move-out");
  if (roll < 43) return ad("cmp-office");
  // One ad link that did not say which ad it was.
  if (roll < 46) return { channel: "GOOGLE_ADS", campaignId: null };
  if (roll < 63) return { channel: "ORGANIC", campaignId: null };
  if (roll < 80) return { channel: "REFERRAL", campaignId: null };
  return { channel: "DIRECT", campaignId: null };
}

/** The made-up click id a demo visitor arrived with. Only ad channels have one. */
export const clickId = (channel: LeadChannel, key: string): string | null =>
  channel === "GOOGLE_ADS" ? `demo-gclid-${hash(`g${key}`).toString(36)}` : channel === "META_ADS" ? `demo-fbclid-${hash(`m${key}`).toString(36)}` : null;

export interface JobFact {
  id: string;
  reference: string;
  cityId: string;
  serviceId: string;
  status: string;
  plannedAt: string;
  endsAt: string;
  startedAt: string | null;
  completedAt: string | null;
  crewIds: string[];
  /** Before VAT; null when there is neither an invoice nor a price. */
  valueMinor: number | null;
  invoice: { totalMinor: number; paidMinor: number } | null;
  source: Source;
}

export function jobFacts(db: MockDb = getDb()): JobFact[] {
  const p3 = getP3();
  const invoices = new Map(db.invoices.filter((i) => i.status !== "VOID" && i.jobId).map((i) => [i.jobId, i]));
  return db.jobs.map((j) => {
    const events = p3.events[j.id] ?? [];
    const eventAt = (to: string) => events.findLast((e) => e.to === to)?.at ?? null;
    const done = j.status === "DONE" || j.status === "PAID";
    const started = done || j.status === "IN_PROGRESS";
    // A start somebody tapped in the demo counts as it is. The seeded history has every job starting exactly on plan,
    // which no business does, so the rest arrive around the planned time and about one in six runs late.
    const tapped = events.findLast((e) => e.to === "IN_PROGRESS" && e.actorName)?.at;
    const h = hash(j.id);
    const late = h % 6 === 0 ? 18 + (h % 25) : (h % 17) - 5;
    const invoice = invoices.get(j.id);
    return {
      id: j.id,
      reference: j.reference,
      cityId: j.cityId,
      serviceId: j.serviceId,
      status: j.status,
      plannedAt: j.startsAt,
      endsAt: j.endsAt,
      startedAt: started ? (tapped ?? new Date(Date.parse(j.startsAt) + late * 60_000).toISOString()) : null,
      completedAt: done ? (eventAt("DONE") ?? j.endsAt) : null,
      crewIds: [...new Set([j.assigneeId, ...(p3.extraCrew[j.id] ?? [])])].filter((id): id is string => !!id),
      valueMinor: invoice ? invoice.subtotalMinor - invoice.discountMinor : (j.priceMinor ?? null),
      invoice: invoice ? { totalMinor: invoice.totalMinor, paidMinor: invoice.paidMinor } : null,
      source: customerSource(j.customerName, j.serviceId, j.cityId),
    };
  });
}

export interface SpendRow {
  campaignId: string;
  day: string;
  amountMinor: number;
  impressions: number;
  clicks: number;
}

/** The last days whose cost has not been imported yet, so the demo has something to import. */
export const SPEND_LAG_DAYS = 3;
const HISTORY_DAYS = 200;
/** About 30 days of cost per campaign when the demo records do not say. */
const MONTHLY: Record<string, number> = { "cmp-deep": 1_842_650, "cmp-tenancy": 1_296_400, "cmp-move-out": 873_150, "cmp-office": 348_920 };

function seededSpend(db: MockDb, now: number): SpendRow[] {
  const today = reportToday(now);
  return db.campaigns.flatMap(({ campaign }) => {
    const c = campaignByName.get(campaign);
    if (!c) return [];
    const daily = (db.campaigns.find((x) => x.campaign === campaign)?.spendMinor ?? MONTHLY[c.id] ?? 0) / 30;
    return Array.from({ length: HISTORY_DAYS - SPEND_LAG_DAYS }, (_, i) => {
      const day = addDays(today, -(i + SPEND_LAG_DAYS));
      const amountMinor = Math.round((daily * (70 + (hash(`${c.id}${day}`) % 61))) / 100);
      // Search ads cost more per view than social ones.
      const impressions = Math.round(amountMinor / (c.channel === "GOOGLE_ADS" ? 26 : 11));
      return { campaignId: c.id, day, amountMinor, impressions, clicks: Math.round(impressions * (c.channel === "GOOGLE_ADS" ? 0.041 : 0.014)) };
    });
  });
}

const KEY = "dispatchly.mock-ad-spend.v1";
const stampOf = (db: MockDb) => `${db.seededOn}|${db.mode ?? "normal"}`;

function importedRows(db: MockDb): Record<string, SpendRow> {
  try {
    const raw = localStorage.getItem(KEY);
    const stored = raw ? (JSON.parse(raw) as { stamp: string; rows: Record<string, SpendRow> }) : null;
    return stored?.stamp === stampOf(db) ? stored.rows : {};
  } catch {
    return {};
  }
}

const keyOf = (r: { campaignId: string; day: string }) => `${r.campaignId}|${r.day}`;

export function adSpend(db: MockDb = getDb(), now = Date.now()): SpendRow[] {
  const rows = new Map(seededSpend(db, now).map((r) => [keyOf(r), r]));
  for (const [key, row] of Object.entries(importedRows(db))) rows.set(key, row);
  return [...rows.values()];
}

/** One row per campaign and day: a day already stored is replaced, not added to. */
export function saveSpend(rows: SpendRow[], db: MockDb = getDb()): { added: number; replaced: number } {
  const known = new Set(adSpend(db).map(keyOf));
  const imported = importedRows(db);
  let replaced = 0;
  for (const row of rows) {
    if (known.has(keyOf(row))) replaced += 1;
    imported[keyOf(row)] = row;
  }
  localStorage.setItem(KEY, JSON.stringify({ stamp: stampOf(db), rows: imported }));
  return { added: rows.length - replaced, replaced };
}

export function resetAdSpend(): void {
  localStorage.removeItem(KEY);
}
