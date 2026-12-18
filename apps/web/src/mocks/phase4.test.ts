/** The Phase 4a mock must answer in the contract's shapes and refuse what the real API refuses. */
import { computeInvoiceTotals, Invoice, InvoiceDetail } from "@dispatchly/shared";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

function asUuids<T>(value: T): T {
  const ids = new Map<string, string>();
  return JSON.parse(JSON.stringify(value), (key, v: unknown) => {
    if (typeof v !== "string" || !/^(id|[a-z]+(Id|ById))$/i.test(key) || v === null) return v;
    if (!ids.has(v)) ids.set(v, `00000000-0000-4000-8000-${String(ids.size).padStart(12, "0")}`);
    return ids.get(v);
  }) as T;
}

let dbMod: typeof import("./db");
let data: typeof import("./phase3-data");
let server: ReturnType<typeof setupServer>;
const ORIGIN = "http://localhost";

const call = async (method: string, path: string, persona: string, body?: unknown) => {
  const res = await fetch(`${ORIGIN}/api/v1${path}`, { method, headers: { "content-type": "application/json", "x-demo-persona": persona }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null };
};
const ADMIN = "usr-morgan";

beforeAll(async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  const session = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) });
  vi.stubGlobal("location", new URL(`${ORIGIN}/`));
  const { PERSONA_HEADER } = await import("@/api/demo-headers");
  expect(PERSONA_HEADER).toBe("x-demo-persona");
  dbMod = await import("./db");
  data = await import("./phase3-data");
  const { phase4Handlers } = await import("./phase4");
  server = setupServer(...phase4Handlers);
  server.listen();
});
afterAll(() => server?.close());

/** A finished job with no live invoice, so the create rules can be tried on it. */
const freshDoneJob = () => {
  const db = dbMod.getDb();
  const job = db.jobs.find((j) => j.status === "DONE" && !db.invoices.some((i) => i.jobId === j.id && i.status !== "VOID"));
  if (!job) throw new Error("the seed has no finished job without an invoice");
  return job;
};

describe("phase 4 mock follows the contract", () => {
  it("every seeded invoice parses as Invoice and InvoiceDetail, with totals from the shared function", async () => {
    const list = await call("GET", "/invoices?pageSize=100", ADMIN);
    expect(list.status).toBe(200);
    for (const row of (list.json!.items as unknown[]).slice(0, 30)) Invoice.parse(asUuids(row));
    for (const inv of dbMod.getDb().invoices.slice(0, 40)) {
      InvoiceDetail.parse(asUuids({ ...inv }));
      expect(inv.number).toMatch(/^INV-\d{6}$/);
      const t = computeInvoiceTotals({ lines: inv.lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor: inv.discountMinor, payments: inv.payments });
      expect([inv.subtotalMinor, inv.taxMinor, inv.totalMinor, inv.paidMinor, inv.amountDueMinor]).toEqual([t.subtotalMinor, t.taxMinor, t.totalMinor, t.paidMinor, t.amountDueMinor]);
    }
  });

  it("is for managers only", async () => {
    for (const persona of ["usr-rosa", "usr-fernhollow"]) {
      expect((await call("GET", "/invoices", persona)).status).toBe(403);
      expect((await call("GET", `/invoices/${dbMod.getDb().invoices[0]?.id}`, persona)).status).toBe(403);
      expect((await call("POST", "/invoices", persona, { jobId: "x" })).status).toBe(403);
    }
  });

  it("filters by job, status and overdue like the API", async () => {
    const overdue = await call("GET", "/invoices?overdue=true&pageSize=100", ADMIN);
    expect((overdue.json!.items as Array<{ isOverdue: boolean }>).every((i) => i.isOverdue)).toBe(true);
    const drafts = await call("GET", "/invoices?status=DRAFT&pageSize=100", ADMIN);
    expect((drafts.json!.items as Array<{ status: string }>).every((i) => i.status === "DRAFT")).toBe(true);
    const some = dbMod.getDb().invoices[0]!;
    const forJob = await call("GET", `/invoices?jobId=${some.jobId}`, ADMIN);
    expect((forJob.json!.items as Array<{ id: string }>).map((i) => i.id)).toContain(some.id);
  });

  it("create: the job must be finished, a job without a quote needs lines, and a second live invoice is a 409 with its number", async () => {
    const db = dbMod.getDb();
    const scheduled = db.jobs.find((j) => j.status === "SCHEDULED")!;
    expect((await call("POST", "/invoices", ADMIN, { jobId: scheduled.id })).json?.code).toBe("job_not_done");

    const job = freshDoneJob();
    expect((await call("POST", "/invoices", ADMIN, { jobId: job.id })).json?.code).toBe("job_has_no_quote");
    const bad = await call("POST", "/invoices", ADMIN, { jobId: job.id, lines: [{ description: "Extra", unitPriceMinor: 100_000, qty: 1 }], discountMinor: 5_000 });
    expect(bad.json?.code).toBe("discount_reason_required");

    const made = await call("POST", "/invoices", ADMIN, { jobId: job.id, lines: [{ description: "Extra", unitPriceMinor: 100_000, qty: 2 }], discountMinor: 5_000, discountReason: "Loyal customer" });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ status: "DRAFT", subtotalMinor: 200_000, discountMinor: 5_000, discountReason: "Loyal customer", paidMinor: 0 });
    expect(made.json?.number).toMatch(/^INV-\d{6}$/);
    expect(made.json?.totalMinor).toBe(computeInvoiceTotals({ lines: [{ quantity: 2, unitPriceMinor: 100_000 }], discountMinor: 5_000 }).totalMinor);

    const again = await call("POST", "/invoices", ADMIN, { jobId: job.id, lines: [{ description: "Extra", unitPriceMinor: 1, qty: 1 }] });
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ code: "job_has_invoice", invoiceId: made.json?.id, invoiceNumber: made.json?.number });
  });

  it("create from a quoted job copies the quote and refuses typed lines", async () => {
    const job = freshDoneJob();
    const quote = data.getP3().quotes.find((q) => q.status === "ACCEPTED")!;
    quote.bookedJobId = job.id;
    expect((await call("POST", "/invoices", ADMIN, { jobId: job.id, lines: [{ description: "x", unitPriceMinor: 1, qty: 1 }] })).json?.code).toBe("invoice_lines_from_quote");
    const made = await call("POST", "/invoices", ADMIN, { jobId: job.id });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ quoteId: quote.id, subtotalMinor: quote.subtotalMinor, discountMinor: quote.discountMinor, taxMinor: quote.taxMinor, totalMinor: quote.totalMinor });
  });

  it("send moves a draft once, and a sent invoice is frozen", async () => {
    const draft = dbMod.getDb().invoices.find((i) => i.status === "DRAFT" && i.paidMinor === 0)!;
    expect((await call("POST", `/invoices/${draft.id}/send`, ADMIN, { dueInDays: 91 })).status).toBe(400);
    const sent = await call("POST", `/invoices/${draft.id}/send`, ADMIN, { dueInDays: 0 });
    expect(sent.status).toBe(200);
    expect(sent.json?.status).toBe("SENT");
    expect(Date.parse(sent.json!.dueAt)).toBe(Date.parse(sent.json!.issuedAt));
    const twice = await call("POST", `/invoices/${draft.id}/send`, ADMIN, {});
    expect(twice.json).toMatchObject({ status: 409, code: "invoice_invalid_transition", invoiceStatus: "SENT" });
  });

  it("sending an invoice that already carries a deposit makes it part paid, not sent", async () => {
    const deposit = dbMod.getDb().invoices.find((i) => i.status === "DRAFT" && i.paidMinor > 0);
    if (!deposit) return; // only when a quoted job was invoiced earlier in this run
    expect((await call("POST", `/invoices/${deposit.id}/send`, ADMIN, {})).json?.status).toMatch(/PART_PAID|PAID/);
  });

  it("void needs a reason, is refused once money was received, and is final", async () => {
    const part = dbMod.getDb().invoices.find((i) => i.status === "PART_PAID")!;
    expect((await call("POST", `/invoices/${part.id}/void`, ADMIN, { reason: "ab" })).status).toBe(400);
    expect((await call("POST", `/invoices/${part.id}/void`, ADMIN, { reason: "x".repeat(501) })).status).toBe(400);
    expect((await call("POST", `/invoices/${part.id}/void`, ADMIN, { reason: "Wrong customer" })).json).toMatchObject({ code: "invoice_has_payments" });

    const sent = dbMod.getDb().invoices.find((i) => i.status === "SENT" && i.paidMinor === 0)!;
    const voided = await call("POST", `/invoices/${sent.id}/void`, ADMIN, { reason: "  Wrong customer  " });
    expect(voided.json).toMatchObject({ status: "VOID", voidReason: "Wrong customer" });
    expect((await call("POST", `/invoices/${sent.id}/void`, ADMIN, { reason: "Wrong customer" })).json?.code).toBe("invoice_invalid_transition");
  });

  it("a city manager sees only their own city", async () => {
    const mine = await call("GET", "/invoices?pageSize=100", "usr-dana");
    const cityIds = new Set((mine.json!.items as Array<{ cityId: string }>).map((i) => i.cityId));
    expect([...cityIds]).toEqual(["city-santa-aurelia"]);
    const other = dbMod.getDb().invoices.find((i) => i.cityId !== "city-santa-aurelia")!;
    expect((await call("GET", `/invoices/${other.id}`, "usr-dana")).json?.code).toBe("not_found");
  });
});
