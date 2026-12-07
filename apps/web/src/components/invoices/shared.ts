import type { Invoice } from "@/api/types";

export const DAY = 86_400_000;
export const isOutstanding = (i: Invoice) => i.status === "SENT" || i.status === "OVERDUE";
export const daysBetween = (a: string, b: number) => Math.round((b - Date.parse(a)) / DAY);
/** Paid so far: part payments, or all of it once PAID. */
export const paidOf = (i: Invoice) => (i.status === "PAID" ? i.totalMinor : Math.min(i.totalMinor, i.paidMinor ?? 0));
/** What the customer still owes. */
export const balanceOf = (i: Invoice) => i.totalMinor - paidOf(i);

export type Seg = "all" | "draft" | "sent" | "overdue" | "paid";
export const SEGS: Seg[] = ["all", "draft", "sent", "overdue", "paid"];
export const SEG_STATUS: Record<Exclude<Seg, "all">, Invoice["status"]> = { draft: "DRAFT", sent: "SENT", overdue: "OVERDUE", paid: "PAID" };

/** Fictional pay page for the demo; the real link comes from the payments provider. */
export const paymentLink = (i: Invoice) => `https://pay.dispatchly.example/i/${i.number.toLowerCase()}`;
