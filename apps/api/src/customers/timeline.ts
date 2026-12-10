import type { TimelineItem } from "@dispatchly/shared";

/**
 * Pure. Merges the per-source rows into one newest-first list and takes a page. Ties on time are broken by id so
 * pages never overlap or skip. `total` counts everything fetched (each source is capped before this is called).
 */
export function pageTimeline(items: readonly TimelineItem[], page: number, pageSize: number): { items: TimelineItem[]; total: number } {
  const sorted = [...items].sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1));
  return { items: sorted.slice((page - 1) * pageSize, page * pageSize), total: sorted.length };
}

const LEAD_EVENT_TITLE: Record<string, string> = {
  ASSIGNED: "Lead assigned",
  REPLIED: "First contact made",
  STATUS: "Lead update",
  NOTE: "Note on lead",
};

const CHANNEL_LABEL: Record<string, string> = {
  GOOGLE_ADS: "Google Ads",
  META_ADS: "Meta Ads",
  ORGANIC: "organic search",
  REFERRAL: "referral",
  DIRECT: "direct",
};

const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");

export const timelineFromLead = (l: { id: string; createdAt: Date; channel: string; utmCampaign: string | null; service: { name: string } }): TimelineItem => ({
  id: `lead:${l.id}`,
  kind: "LEAD_RECEIVED",
  at: l.createdAt.toISOString(),
  title: "Lead received",
  text: cap(`${l.service.name} via ${CHANNEL_LABEL[l.channel] ?? l.channel}${l.utmCampaign ? ` (${l.utmCampaign})` : ""}`, 4000),
  by: null,
  ref: { type: "lead", id: l.id },
});

export const timelineFromLeadEvent = (e: { id: string; leadId: string; kind: string; at: Date; text: string; actor: { name: string } | null }): TimelineItem => ({
  id: `lead-event:${e.id}`,
  kind: "LEAD_EVENT",
  at: e.at.toISOString(),
  title: LEAD_EVENT_TITLE[e.kind] ?? "Lead update",
  text: cap(e.text, 4000),
  by: e.actor?.name ?? null,
  ref: { type: "lead", id: e.leadId },
});

export const timelineFromNote = (n: { id: string; customerId: string; body: string; createdAt: Date; author: { name: string } | null }): TimelineItem => ({
  id: `note:${n.id}`,
  kind: /^Merged duplicate customer/i.test(n.body) ? "MERGE" : "NOTE",
  at: n.createdAt.toISOString(),
  title: /^Merged duplicate customer/i.test(n.body) ? "Customers merged" : "Note",
  text: cap(n.body, 4000),
  by: n.author?.name ?? null,
  ref: { type: "customer", id: n.customerId },
});

export const timelineFromQuote = (q: { id: string; status: string; createdAt: Date; sentAt: Date | null; acceptedAt: Date | null }): TimelineItem => ({
  id: `quote:${q.id}`,
  kind: "QUOTE",
  at: (q.acceptedAt ?? q.sentAt ?? q.createdAt).toISOString(),
  title: `Quote ${titleCase(q.status)}`,
  text: null,
  by: null,
  ref: { type: "quote", id: q.id },
});

export const timelineFromBooking = (b: { id: string; status: string; createdAt: Date; startsAt: Date }): TimelineItem => ({
  id: `booking:${b.id}`,
  kind: "BOOKING",
  at: b.createdAt.toISOString(),
  title: `Booking ${titleCase(b.status)}`,
  text: `Starts ${b.startsAt.toISOString()}`,
  by: null,
  ref: { type: "booking", id: b.id },
});

export const timelineFromJob = (j: { id: string; reference: string; status: string; createdAt: Date; startedAt: Date | null; completedAt: Date | null }): TimelineItem => ({
  id: `job:${j.id}`,
  kind: "JOB",
  at: (j.completedAt ?? j.startedAt ?? j.createdAt).toISOString(),
  title: `Job ${j.reference} ${titleCase(j.status)}`,
  text: null,
  by: null,
  ref: { type: "job", id: j.id },
});

export const timelineFromInvoice = (i: { id: string; number: string; status: string; createdAt: Date; issuedAt: Date | null }): TimelineItem => ({
  id: `invoice:${i.id}`,
  kind: "INVOICE",
  at: (i.issuedAt ?? i.createdAt).toISOString(),
  title: `Invoice ${i.number} ${titleCase(i.status)}`,
  text: null,
  by: null,
  ref: { type: "invoice", id: i.id },
});
