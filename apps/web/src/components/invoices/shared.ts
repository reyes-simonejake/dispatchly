import type { Invoice } from "@dispatchly/shared";
import { formatDay, formatMoney } from "@/lib/format";

export const DAY = 86_400_000;

/** The tabs on the list. "open" is everything sent that has not been paid in full yet. */
export type Seg = "all" | "draft" | "open" | "overdue" | "paid" | "void";
export const SEGS: Seg[] = ["all", "overdue", "open", "draft", "paid", "void"];
export const SEG_LABEL: Record<Seg, string> = { all: "All", draft: "Drafts", open: "Waiting", overdue: "Overdue", paid: "Paid", void: "Void" };
export const SEG_TITLE: Record<Seg, string> = { all: "All invoices", draft: "Drafts, not sent yet", open: "Waiting for payment", overdue: "Overdue", paid: "Paid", void: "Voided" };

export function inSeg(i: Pick<Invoice, "status" | "isOverdue">, seg: Seg): boolean {
  switch (seg) {
    case "all":
      return true;
    case "draft":
      return i.status === "DRAFT";
    case "open":
      return i.status === "SENT" || i.status === "PART_PAID";
    case "overdue":
      return i.isOverdue;
    case "paid":
      return i.status === "PAID";
    case "void":
      return i.status === "VOID";
  }
}

/** Whole days from `now` to `iso`: positive is in the future. */
export const daysUntil = (iso: string, now: number) => Math.ceil((Date.parse(iso) - now) / DAY);

/** One plain line about where an invoice stands, from the list row alone. */
export function standingLine(i: Invoice, now: number): string {
  if (i.status === "DRAFT") return "Not sent yet";
  if (i.status === "VOID") return "Voided";
  if (i.status === "PAID") return i.paidAt ? `Paid ${formatDay(i.paidAt)}` : "Paid";
  const part = i.paidMinor > 0 ? ` · ${formatMoney(i.paidMinor).replace(/\.00$/, "")} paid` : "";
  if (i.dueAt === null) return `Due on receipt${part}`;
  const d = daysUntil(i.dueAt, now);
  if (i.isOverdue) {
    const late = Math.max(1, -d);
    return `${late} ${late === 1 ? "day" : "days"} late${part}`;
  }
  if (d <= 0) return `Due today${part}`;
  return `Due in ${d} ${d === 1 ? "day" : "days"}${part}`;
}

/** Job statuses that can be invoiced. */
export const canInvoiceJob = (status: string) => status === "DONE" || status === "PAID";

const RANK = (i: Invoice) => (i.isOverdue ? 0 : i.status === "DRAFT" ? 1 : i.status === "SENT" || i.status === "PART_PAID" ? 2 : i.status === "PAID" ? 3 : 4);
const at = (iso: string | null) => (iso === null ? 0 : Date.parse(iso));

/** What needs you first: overdue (longest late on top), then drafts, then sent by due date, then paid and void, newest first. */
export const byNeedsYou = (a: Invoice, b: Invoice): number => {
  const rank = RANK(a) - RANK(b);
  if (rank !== 0) return rank;
  if (RANK(a) === 0 || RANK(a) === 2) return at(a.dueAt) - at(b.dueAt);
  if (RANK(a) === 3) return at(b.paidAt) - at(a.paidAt);
  return at(b.issuedAt ?? b.dueAt) - at(a.issuedAt ?? a.dueAt) || b.number.localeCompare(a.number);
};
