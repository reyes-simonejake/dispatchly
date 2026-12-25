/** The Phase 4b mock must refuse what the API refuses, move money once per key, and end the demo story on MATCHED. */
import { PaymentAnomaly, PaymentLink, ReconciliationReport } from "@dispatchly/shared";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { utcDay } from "@/lib/date-range";

let dbMod: typeof import("./db");
let server: ReturnType<typeof setupServer>;
const ORIGIN = "http://localhost";
const ADMIN = "usr-morgan";
let MANAGER = "";
let CREW = "";

const call = async (method: string, path: string, persona: string, body?: unknown, key?: string) => {
  const res = await fetch(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", "x-demo-persona": persona, ...(key ? { "idempotency-key": key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> };
};

beforeAll(async () => {
  for (const name of ["localStorage", "sessionStorage"]) {
    const store = new Map<string, string>();
    vi.stubGlobal(name, { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  }
  vi.stubGlobal("location", new URL(`${ORIGIN}/`));
  dbMod = await import("./db");
  const { phase4bHandlers } = await import("./phase4b");
  const { phase4Handlers } = await import("./phase4");
  server = setupServer(...phase4Handlers, ...phase4bHandlers);
  server.listen();
  const people = dbMod.getDb().personas;
  MANAGER = people.find((p) => p.role === "CITY_MANAGER")!.id;
  CREW = people.find((p) => p.role === "STAFF")!.id;
});
afterAll(() => server?.close());

/** A sent invoice with money owed and no open link; each test takes its own. */
const taken = new Set<string>();
const owing = () => {
  const inv = dbMod.getDb().invoices.find((i) => !taken.has(i.id) && i.status === "SENT" && i.paidMinor === 0 && i.totalMinor > 100_000 && i.payments.every((p) => p.status !== "PENDING"));
  if (!inv) throw new Error("the seed has no invoice left to try");
  taken.add(inv.id);
  return inv;
};
const cash = (amountMinor: number) => ({ amountMinor, method: "CASH", receivedAt: new Date(Date.now() - 60_000).toISOString() });
const range = () => `from=${utcDay(Date.now() - 300 * 86_400_000)}&to=${utcDay(Date.now())}`;

describe("pay links", () => {
  it("needs a key, takes no amount, and hands out one open link per invoice", async () => {
    const inv = owing();
    const path = `/invoices/${inv.id}/payment-link`;
    expect((await call("POST", path, ADMIN, {})).json.code).toBe("idempotency_key_required");
    expect((await call("POST", path, ADMIN, { amountMinor: 1 }, "key-amount-1")).status).toBe(400);
    const first = await call("POST", path, ADMIN, {}, "key-link-0001");
    expect(first.status).toBe(201);
    expect(first.json.amountMinor).toBe(inv.totalMinor);
    expect(PaymentLink.shape.url.safeParse(first.json.url).success).toBe(true);
    const replay = await call("POST", path, ADMIN, {}, "key-link-0001");
    expect(replay.json.paymentId).toBe(first.json.paymentId);
    const second = await call("POST", path, ADMIN, {}, "key-link-0002");
    expect(second.status).toBe(200);
    expect(second.json).toMatchObject({ reused: true, paymentId: first.json.paymentId });
    // While it is out: no cash, no voiding.
    expect((await call("POST", `/invoices/${inv.id}/payments`, ADMIN, cash(100), "key-cash-0001")).json.code).toBe("invoice_has_pending_payment");
    expect((await call("POST", `/invoices/${inv.id}/void`, ADMIN, { reason: "wrong price" })).json.code).toBe("invoice_has_pending_payment");
    // Cancelling closes it, and again answers the same.
    expect((await call("POST", `/payments/${first.json.paymentId}/cancel-link`, ADMIN, {})).json.status).toBe("FAILED");
    expect((await call("POST", `/payments/${first.json.paymentId}/cancel-link`, ADMIN, {})).status).toBe(200);
  });

  it("refuses a settled invoice and a key used for another invoice; crew see nothing", async () => {
    const paid = dbMod.getDb().invoices.find((i) => i.status === "PAID")!;
    expect((await call("POST", `/invoices/${paid.id}/payment-link`, ADMIN, {}, "key-paid-0001")).json.code).toBe("invoice_not_payable");
    const a = owing();
    const b = owing();
    await call("POST", `/invoices/${a.id}/payment-link`, ADMIN, {}, "key-shared-01");
    expect((await call("POST", `/invoices/${b.id}/payment-link`, ADMIN, {}, "key-shared-01")).json.code).toBe("idempotency_key_reused");
    expect((await call("POST", `/invoices/${b.id}/payment-link`, CREW, {}, "key-crew-0001")).status).toBe(403);
    expect((await call("GET", "/payments", CREW)).status).toBe(403);
    expect((await call("GET", `/reconciliation?${range()}`, CREW)).status).toBe(403);
  });
});

describe("manual payments and refunds", () => {
  it("records part payments once per key and never more than is owed; only the owner may", async () => {
    const inv = owing();
    const path = `/invoices/${inv.id}/payments`;
    const half = cash(50_000);
    expect((await call("POST", path, MANAGER, half, "key-mgr-00001")).status).toBe(403);
    expect((await call("POST", path, ADMIN, cash(inv.totalMinor + 1), "key-over-0001")).json.code).toBe("payment_exceeds_balance");
    expect((await call("POST", path, ADMIN, { ...half, receivedAt: new Date(Date.now() + 3_600_000).toISOString() }, "key-future-01")).json.code).toBe("received_at_in_future");
    const first = await call("POST", path, ADMIN, half, "key-half-0001");
    const again = await call("POST", path, ADMIN, half, "key-half-0001");
    expect(again.json.id).toBe(first.json.id);
    const after = (await call("GET", `/invoices/${inv.id}`, ADMIN)).json;
    expect(after).toMatchObject({ status: "PART_PAID", paidMinor: 50_000 });
  });

  it("settles a cash refund at once, leaves a card refund waiting, and limits both to what is left", async () => {
    const inv = owing();
    const paid = await call("POST", `/invoices/${inv.id}/payments`, ADMIN, cash(80_000), "key-refcash-1");
    const refunds = `/payments/${paid.json.id}/refunds`;
    expect((await call("POST", refunds, MANAGER, { amountMinor: 100, reason: "not the owner" }, "key-ref-mgr01")).status).toBe(403);
    const done = await call("POST", refunds, ADMIN, { amountMinor: 30_000, reason: "Window was missed" }, "key-ref-00001");
    expect(done.json.status).toBe("SUCCEEDED");
    expect((await call("GET", `/invoices/${inv.id}`, ADMIN)).json.paidMinor).toBe(50_000);
    expect((await call("POST", refunds, ADMIN, { amountMinor: 60_000, reason: "too much" }, "key-ref-00002")).json.code).toBe("refund_exceeds_payment");

    const card = owing();
    const link = await call("POST", `/invoices/${card.id}/payment-link`, ADMIN, {}, "key-card-0001");
    await call("POST", `/demo/payments/${link.json.paymentId}/pay`, ADMIN);
    const waiting = await call("POST", `/payments/${link.json.paymentId}/refunds`, ADMIN, { amountMinor: card.totalMinor, reason: "Cancelled the visit" }, "key-ref-card1");
    expect(waiting.json.status).toBe("PENDING");
    // The list says so from the data, for whoever reads it, and nothing is left to refund.
    const listed = (await call("GET", `/payments?invoiceId=${card.id}`, ADMIN)).json.items.find((p: { id: string }) => p.id === link.json.paymentId);
    expect(listed).toMatchObject({ pendingRefundMinor: card.totalMinor, pendingDisputeMinor: 0 });
    // The pending one already holds the whole amount.
    expect((await call("POST", `/payments/${link.json.paymentId}/refunds`, ADMIN, { amountMinor: 100, reason: "second try" }, "key-ref-card2")).json.code).toBe("payment_not_refundable");
  });
});

describe("lists and reconciliation", () => {
  it("reports disputed money apart from refunds and refuses to refund it", async () => {
    const rows = (await call("GET", "/payments?pageSize=100&method=CARD", ADMIN)).json.items;
    const disputed = rows.find((p: { pendingDisputeMinor: number }) => p.pendingDisputeMinor > 0);
    expect(disputed).toMatchObject({ pendingDisputeMinor: disputed.amountMinor, pendingRefundMinor: 0 });
    const refused = await call("POST", `/payments/${disputed.id}/refunds`, ADMIN, { amountMinor: 100, reason: "they disputed it" }, "key-ref-disp1");
    expect(refused.json.code).toBe("payment_not_refundable");
  });

  it("filters payments by status and invoice, newest first, inside the manager's city", async () => {
    const all = (await call("GET", "/payments?pageSize=100", MANAGER)).json;
    const city = dbMod.getDb().personas.find((p) => p.id === MANAGER)!.cityId;
    expect(all.items.every((p: { cityId: string }) => p.cityId === city)).toBe(true);
    const failed = (await call("GET", "/payments?status=FAILED", ADMIN)).json;
    expect(failed.items.length).toBeGreaterThan(0);
    expect(failed.items.every((p: { status: string }) => p.status === "FAILED")).toBe(true);
    expect((await call("GET", "/payments?status=NOPE", ADMIN)).status).toBe(400);
  });

  it("demo story: a paid pay link ends on a MATCHED row", async () => {
    const inv = owing();
    const link = await call("POST", `/invoices/${inv.id}/payment-link`, ADMIN, {}, "key-story-001");
    await call("POST", `/demo/payments/${link.json.paymentId}/pay`, ADMIN);
    const report = (await call("GET", `/reconciliation?${range()}&state=MATCHED&pageSize=100`, ADMIN)).json;
    const row = report.items.find((r: { invoiceId: string }) => r.invoiceId === inv.id);
    expect(row).toMatchObject({ state: "MATCHED", amountDueMinor: 0, mismatches: [] });
    expect(ReconciliationReport.shape.summary.safeParse(report.summary).success).toBe(true);
  });

  it("flags only what was planted, and refuses a range over 366 days", async () => {
    const report = (await call("GET", `/reconciliation?${range()}&state=MISMATCH&pageSize=100`, ADMIN)).json;
    const kinds = new Set(report.items.flatMap((r: { mismatches: Array<{ kind: string }> }) => r.mismatches.map((m) => m.kind)));
    expect([...kinds].sort()).toEqual(["AMOUNT_MISMATCH", "CHARGEBACK", "ORPHAN_PAYMENT"]);
    expect((await call("GET", "/reconciliation?from=2024-01-01&to=2026-01-01", ADMIN)).status).toBe(400);
  });
});

describe("open items", () => {
  const open = async (persona: string) => (await call("GET", "/reconciliation/anomalies?pageSize=100", persona)).json;

  it("lists open items in the contract's shape, a manager only their city's, crew none", async () => {
    const all = await open(ADMIN);
    expect(all.total).toBeGreaterThan(0);
    for (const item of all.items) expect(PaymentAnomaly.omit({ id: true, cityId: true, invoiceId: true, paymentId: true }).safeParse(item).success).toBe(true);
    const city = dbMod.getDb().personas.find((p) => p.id === MANAGER)!.cityId;
    expect((await open(MANAGER)).items.every((a: { cityId: string }) => a.cityId === city)).toBe(true);
    expect((await call("GET", "/reconciliation/anomalies", CREW)).status).toBe(403);
  });

  it("is marked handled once, by the owner, with a note", async () => {
    const [item] = (await open(ADMIN)).items;
    const path = `/reconciliation/anomalies/${item.id}/resolve`;
    expect((await call("POST", path, MANAGER, { note: "Checked it" })).status).toBe(403);
    for (const note of ["  a ", "x".repeat(501)]) {
      const bad = await call("POST", path, ADMIN, { note });
      expect(bad.status).toBe(400);
      expect(bad.json.errors[0].path).toBe("note");
    }
    const done = await call("POST", path, ADMIN, { note: "  Given back at Stripe  " });
    expect(done.json).toMatchObject({ note: "Given back at Stripe", resolvedById: ADMIN });
    expect((await call("POST", path, ADMIN, { note: "again" })).json.code).toBe("anomaly_already_resolved");
    expect((await open(ADMIN)).items.some((a: { id: string }) => a.id === item.id)).toBe(false);
  });
});
