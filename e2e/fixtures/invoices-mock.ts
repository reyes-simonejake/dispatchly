/**
 * Mock-mode helpers for the invoice screens. The demo API is in the page (MSW), so a test talks to it with fetch from the page,
 * as any persona (the `x-demo-persona` header), and patches the demo data the way the app's own handlers would have.
 */
import type { Page } from "@playwright/test";
import { PERSONAS, type PersonaKey } from "./personas";

export interface InvoiceRow {
  id: string;
  number: string;
  status: "DRAFT" | "SENT" | "PART_PAID" | "PAID" | "VOID";
  isOverdue: boolean;
  cityId: string;
  customerName: string;
  jobReference: string | null;
  totalMinor: number;
  paidMinor: number;
  amountDueMinor?: number;
  issuedAt: string | null;
  dueAt: string | null;
}

export interface Reply<T> {
  status: number;
  body: T;
}

/** A call to the demo API as `persona`. Waits for the app to have rendered, because the mock only answers once it is running. */
export async function call<T = unknown>(page: Page, method: string, path: string, persona: PersonaKey, body?: unknown): Promise<Reply<T>> {
  // A sheet may be open over the page, which hides the heading from the accessibility tree: wait for the app shell itself.
  await page.getByRole("main", { includeHidden: true }).waitFor({ state: "attached" });
  return page.evaluate(
    async ([m, p, id, b]) => {
      const res = await fetch(p!, { method: m, headers: { "x-demo-persona": id!, accept: "application/json", ...(b ? { "content-type": "application/json" } : {}) }, body: b ?? undefined });
      return { status: res.status, body: (await res.json().catch(() => null)) as never };
    },
    [method, path, PERSONAS[persona].id, body === undefined ? null : JSON.stringify(body)] as const,
  );
}

export const allInvoices = async (page: Page, persona: PersonaKey = "admin") => (await call<{ items: InvoiceRow[]; total: number }>(page, "GET", "/api/v1/invoices?pageSize=100", persona)).body;

/** Money as the app writes it: ₱1,234.00. */
export const peso = (minor: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(minor / 100);

export interface DoneJobs {
  /** A finished job with no live invoice and no quote. */
  plain: { id: string; reference: string };
  /** A finished job with no live invoice, booked from the demo's quote-3 (accepted, with a discount and a deposit). */
  quoted: { id: string; reference: string };
  /** A finished job that already has a live invoice. */
  invoiced: { id: string; reference: string; invoiceId: string; invoiceNumber: string };
}

/**
 * Finds finished jobs for the three create paths. The demo seed has one finished job without an invoice; more are made the way a
 * manager would, by voiding a sent invoice that nobody paid. The second is then "booked from" an accepted quote by setting the quote's
 * `bookedJobId` (the demo has no accepted-and-booked-and-finished quote in its seed), and the page is reloaded to read it.
 */
export async function prepareDoneJobs(page: Page): Promise<DoneJobs> {
  await page.goto("/dashboard");
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  const found = await page.evaluate(async () => {
    const h = { "x-demo-persona": "usr-morgan", "content-type": "application/json" };
    const get = async (p: string) => (await fetch(p, { headers: h })).json();
    const jobs = [...(await get("/api/v1/jobs?pageSize=100&page=1")).items, ...(await get("/api/v1/jobs?pageSize=100&page=2")).items].filter((j: { status: string }) => j.status === "DONE");
    const rows: Array<{ id: string; reference: string; live: { id: string; number: string; status: string; paidMinor: number } | null }> = [];
    for (const j of jobs) {
      const live = (await get(`/api/v1/invoices?jobId=${j.id}`)).items.find((i: { status: string }) => i.status !== "VOID") ?? null;
      rows.push({ id: j.id, reference: j.reference, live });
    }
    const free = rows.filter((r) => !r.live);
    for (const r of rows) {
      if (free.length >= 2) break;
      if (r.live && r.live.status === "SENT" && r.live.paidMinor === 0) {
        const res = await fetch(`/api/v1/invoices/${r.live.id}/void`, { method: "POST", headers: h, body: JSON.stringify({ reason: "Qa fixture: free the job for a new invoice" }) });
        if (res.ok) free.push({ ...r, live: null });
      }
    }
    const taken = rows.find((r) => r.live && !free.includes(r));
    return { free: free.map((r) => ({ id: r.id, reference: r.reference })), taken: taken ? { id: taken.id, reference: taken.reference, invoiceId: taken.live!.id, invoiceNumber: taken.live!.number } : null };
  });
  if (found.free.length < 2 || !found.taken) throw new Error(`the demo data has too few finished jobs (free ${found.free.length}, with invoice ${found.taken ? 1 : 0})`);
  const [plain, quoted] = found.free as [{ id: string; reference: string }, { id: string; reference: string }];
  await page.evaluate((jobId) => {
    const key = "dispatchly.mock-p3.v1";
    const state = JSON.parse(localStorage.getItem(key) ?? "null") as { quotes: Array<{ id: string; bookedJobId: string | null }> } | null;
    const quote = state?.quotes.find((q) => q.id === "quote-3");
    if (!state || !quote) throw new Error("the demo's quote-3 is missing");
    quote.bookedJobId = jobId;
    localStorage.setItem(key, JSON.stringify(state));
  }, quoted.id);
  await page.reload();
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  return { plain, quoted, invoiced: found.taken };
}

/** Any job that is booked but not started (never invoiceable). The jobs list is paged, so look through the pages. */
export async function aScheduledJob(page: Page): Promise<{ id: string }> {
  for (const n of [1, 2]) {
    const job = (await call<{ items: Array<{ id: string; status: string }> }>(page, "GET", `/api/v1/jobs?pageSize=100&page=${n}`, "admin")).body.items.find((j) => j.status === "SCHEDULED");
    if (job) return job;
  }
  throw new Error("the demo data has no scheduled job");
}

/** Voids one sent, unpaid invoice (the demo seed has no voided invoice) and returns its row, as a manager would from the screen. */
export async function voidOne(page: Page, reason = "Wrong customer, qa fixture"): Promise<InvoiceRow> {
  const { items } = await allInvoices(page);
  const target = items.find((i) => i.status === "SENT" && i.paidMinor === 0)!;
  const r = await call(page, "POST", `/api/v1/invoices/${target.id}/void`, "admin", { reason });
  if (r.status !== 200) throw new Error(`could not void ${target.number}: ${r.status}`);
  return { ...target, status: "VOID" };
}
