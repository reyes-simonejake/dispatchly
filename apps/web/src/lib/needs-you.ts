import type { Invoice, Lead } from "@/api/types";

/** What the list needs from an inquiry: the demo's rows and the API's inbox rows both have it. */
export type WaitingLead = Pick<Lead, "id" | "customerName" | "cityId" | "serviceId" | "status" | "assigneeId" | "createdAt"> & { slaDueAt: string | null };
import { formatDuration, formatMoney } from "./format";
import type { Lookups } from "./lookups";

/** One thing to do. The phone list and the desktop table are both drawn from this. */
export interface NeedsYouItem {
  id: string;
  ref: string;
  href: string;
  /** Who it is about. */
  name: string;
  /** The one thing to do, as a button word. */
  action: "Reply" | "Open" | "Assign";
  /** The task as a sentence, for the table. */
  title: string;
  /** The service they asked for, or the amount they owe. */
  what: string;
  /** Where it stands, as a phrase: who has it, or whether they were reminded. */
  state: string;
  city: string;
  status: { tone: "actNow" | "atRisk"; label: string };
  at: string;
  rank: number;
  /** Older means more urgent within the same rank. */
  due: string;
}

const isOpen = (l: WaitingLead) => l.status === "NEW" || l.status === "ASSIGNED";
const mins = (ms: number) => Math.round(ms / 60_000);

/**
 * Most urgent first: people waiting too long for a reply (longest wait on top), then late
 * payments (oldest due date first), then inquiries nobody is looking after yet.
 */
export function buildNeedsYou(leads: WaitingLead[], invoices: Invoice[], now: number, lk: Pick<Lookups, "city" | "service" | "person">): NeedsYouItem[] {
  const items: NeedsYouItem[] = [];
  for (const l of leads.filter(isOpen)) {
    // No deadline yet means routing has not run: it cannot be late.
    const late = l.slaDueAt === null ? 0 : mins(now - Date.parse(l.slaDueAt));
    if (late <= 0 && l.assigneeId !== null) continue;
    const owner = lk.person(l.assigneeId);
    items.push({
      id: l.id,
      ref: l.id.replace(/^lead-/, "LD-").toUpperCase(),
      href: `/leads?open=${l.id}`,
      name: l.customerName,
      action: late > 0 ? "Reply" : "Assign",
      title: late > 0 ? `Reply to ${l.customerName}` : `Find someone to reply to ${l.customerName}`,
      what: lk.service(l.serviceId),
      // The chip already says "No one on it" for a lead that is not late yet.
      state: late <= 0 ? "reply not due yet" : owner ? `with ${owner}` : "no one on it yet",
      city: lk.city(l.cityId),
      status: late > 0 ? { tone: "actNow", label: `Waiting ${formatDuration(late)}` } : { tone: "atRisk", label: "No one on it" },
      at: l.createdAt,
      rank: late > 0 ? 0 : 2,
      due: l.slaDueAt ?? l.createdAt,
    });
  }
  for (const i of invoices.filter((x) => x.isOverdue && x.dueAt !== null)) {
    const dueAt = i.dueAt ?? new Date(now).toISOString();
    const days = Math.round((now - Date.parse(dueAt)) / 86_400_000);
    items.push({
      id: i.id,
      ref: i.number,
      href: `/invoices?open=${i.id}`,
      name: i.customerName,
      action: "Open",
      title: `${i.customerName} is late paying`,
      what: formatMoney(i.totalMinor),
      state: i.lastReminderAt ? "already reminded once" : "not reminded yet",
      city: lk.city(i.cityId),
      status: { tone: "actNow", label: `${days} ${days === 1 ? "day" : "days"} late paying` },
      at: dueAt,
      rank: 1,
      due: dueAt,
    });
  }
  return items.sort((a, b) => a.rank - b.rank || a.due.localeCompare(b.due));
}
