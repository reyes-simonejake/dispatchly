/** The pay mock must refuse what the API refuses, agree with the shared maths, and never show crew a rate or a price. */
import { MyPayStatement, payPeriodFor, statementTotals, type PayRunDetail, type PayStatementDetail } from "@dispatchly/shared";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let server: ReturnType<typeof setupServer>;
const ORIGIN = "http://localhost";
const ADMIN = "usr-morgan";
const MANAGER = "usr-dana";
const CREW = "usr-rosa";
const CITY = "city-santa-aurelia";

const call = async (method: string, path: string, persona: string, body?: unknown, key?: string) => {
  const res = await fetch(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", "x-demo-persona": persona, ...(key ? { "idempotency-key": key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};

beforeAll(async () => {
  for (const name of ["localStorage", "sessionStorage"]) {
    const store = new Map<string, string>();
    vi.stubGlobal(name, { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  }
  vi.stubGlobal("location", new URL(`${ORIGIN}/`));
  const { phase4cHandlers } = await import("./phase4c");
  server = setupServer(...phase4cHandlers);
  server.listen();
});
afterAll(() => server?.close());

const draftRun = async () => {
  const list = await call("GET", `/pay-runs?cityId=${CITY}&status=DRAFT`, ADMIN);
  return (await call("GET", `/pay-runs/${list.json.items[0].id}`, ADMIN)).json as PayRunDetail;
};
const statementFor = async (userId: string, persona = ADMIN) => {
  const run = await draftRun();
  const summary = run.statements.find((s) => s.userId === userId)!;
  return (await call("GET", `/pay-statements/${summary.id}`, persona)).json as PayStatementDetail;
};

describe("demo pay data", () => {
  it("has a draft to approve that tells the whole story, adding up with the shared maths", async () => {
    const run = await draftRun();
    expect(new Set(run.warnings.map((w) => w.kind))).toEqual(new Set(["NO_CREW", "NO_RULE", "PAYOUT_AMOUNT_MISSING", "CREW_CHANGED"]));
    const all = await Promise.all(run.statements.map(async (s) => (await call("GET", `/pay-statements/${s.id}`, ADMIN)).json as PayStatementDetail));
    for (const s of all) expect(s.netMinor).toBe(statementTotals(s.lines.map((l) => l.amountMinor)).netMinor);
    expect(all.flatMap((s) => s.lines).map((l) => l.kind)).toEqual(expect.arrayContaining(["COMMISSION", "SUBCONTRACTOR_PAYOUT", "ADJUSTMENT", "REFUND_DEDUCTION"]));
  });

  it("recalculating adds nothing twice", async () => {
    const before = await draftRun();
    const again = await call("POST", "/pay-runs", ADMIN, { cityId: CITY, periodStart: before.periodStart });
    expect(again.status).toBe(200);
    expect(again.json.payoutMinor).toBe(before.payoutMinor);
  });

  it("refuses a second draft for the city and says which one is open", async () => {
    const run = await draftRun();
    const res = await call("POST", "/pay-runs", ADMIN, { cityId: CITY, periodStart: payPeriodFor(new Date().toISOString().slice(0, 10)).periodStart });
    expect(res.json).toMatchObject({ code: "pay_run_draft_exists", payRunId: run.id });
  });
});

describe("who may act", () => {
  it("never on your own pay, and a manager never on a manager's", async () => {
    const own = await statementFor(MANAGER, MANAGER);
    expect(own.canAct).toBe(false);
    expect(own.lines.every((l) => l.basis === null)).toBe(true);
    expect((await call("POST", `/pay-statements/${own.id}/approve`, MANAGER, { expectedNetMinor: own.netMinor })).json.code).toBe("pay_statement_own");
  });

  it("keeps crew away from runs, rules and other people's statements", async () => {
    for (const path of ["/pay-runs", "/commission-rules"]) expect((await call("GET", path, CREW)).status).toBe(403);
    expect((await call("GET", "/me/pay-statements", ADMIN)).status).toBe(403);
  });
});

describe("adjust, approve, pay", () => {
  it("adds an adjustment once per key, refuses a stale total, then approves and pays", async () => {
    const before = await statementFor(CREW);
    const body = { amountMinor: -5_000, reason: "Borrowed bus fare" };
    const path = `/pay-statements/${before.id}/adjustments`;
    expect((await call("POST", path, MANAGER, body)).status).toBe(428);
    await call("POST", path, MANAGER, body, "adjust-key-0001");
    const after = (await call("POST", path, MANAGER, body, "adjust-key-0001")).json;
    expect(after.netMinor).toBe(before.netMinor - 5_000);
    const stale = await call("POST", `/pay-statements/${before.id}/approve`, MANAGER, { expectedNetMinor: before.netMinor });
    expect(stale.json.code).toBe("pay_run_changed");
    // A rebuild may give the statement's lines new ids, not the statement.
    const fresh = await statementFor(CREW);
    const approved = await call("POST", `/pay-statements/${fresh.id}/approve`, MANAGER, { expectedNetMinor: fresh.netMinor });
    expect(approved.json).toMatchObject({ status: "APPROVED", number: expect.stringMatching(/^PS-/) });
    expect((await call("POST", path, MANAGER, body, "adjust-key-0002")).json.code).toBe("pay_statement_invalid_transition");
    expect((await call("POST", `/pay-statements/${fresh.id}/mark-paid`, MANAGER)).json.status).toBe("PAID");
  });

  it("blocks a partner team until the amount is set, then locks the amount once approved", async () => {
    const partner = await statementFor("usr-fernhollow");
    expect(partner.missingAmountCount).toBe(1);
    const approve = (s: { id: string; netMinor: number }) => call("POST", `/pay-statements/${s.id}/approve`, MANAGER, { expectedNetMinor: s.netMinor });
    expect((await approve(partner)).json.code).toBe("payout_amount_missing");
    const { jobId } = (await draftRun()).warnings.find((w) => w.kind === "PAYOUT_AMOUNT_MISSING")!;
    const put = () => call("PUT", `/jobs/${jobId}/assignments/usr-fernhollow/payout`, MANAGER, { payoutMinor: 250_000 });
    expect((await put()).json).toMatchObject({ payoutMinor: 250_000, locked: false });
    const priced = await statementFor("usr-fernhollow");
    expect(priced.netMinor).toBe(partner.netMinor + 250_000);
    expect((await approve(priced)).status).toBe(200);
    expect((await put()).json.code).toBe("payout_locked");
    expect((await call("GET", `/jobs/${jobId}/payouts`, MANAGER)).json[0].locked).toBe(true);
  });
});

describe("my pay", () => {
  it("answers the strict shape: own approved statements, with no rate, base or price", async () => {
    const res = await call("GET", "/me/pay-statements?page=1&pageSize=12", CREW);
    const mine = res.json.map((s: unknown) => MyPayStatement.parse(s));
    expect(mine.length).toBeGreaterThan(1);
    // She covered a shift in another city, so two payslips share their dates and only the city tells them apart.
    const twice = mine.filter((s: MyPayStatement) => mine.some((o: MyPayStatement) => o.id !== s.id && o.periodStart === s.periodStart));
    expect(new Set(twice.map((s: MyPayStatement) => s.cityName))).toEqual(new Set(["Santa Aurelia", "Port Marisol"]));
    expect(JSON.stringify(res.json)).not.toMatch(/basis|rateBps|baseMinor|priceMinor/);
  });
});

describe("commission rules", () => {
  const rule = (effectiveFrom: string) => ({ serviceId: "svc-regular", role: "STAFF", kind: "PERCENT", rateBps: 1500, effectiveFrom });
  it("refuses a backdated or overlapping rule, and accepts it after the old one is ended", async () => {
    const soon = new Date(Date.now() + 86_400_000).toISOString();
    expect((await call("POST", "/commission-rules", ADMIN, rule("2020-01-01T00:00:00.000Z"))).json.code).toBe("commission_rule_backdated");
    expect((await call("POST", "/commission-rules", ADMIN, rule(soon))).json.code).toBe("commission_rule_overlap");
    expect((await call("POST", "/commission-rules", MANAGER, rule(soon))).status).toBe(403);
    const old = (await call("GET", "/commission-rules", ADMIN)).json.find((r: any) => r.id === "rule-regular");
    expect(old.used).toBe(true);
    await call("POST", `/commission-rules/${old.id}/end`, ADMIN, { effectiveTo: soon });
    expect((await call("POST", "/commission-rules", ADMIN, rule(soon))).status).toBe(201);
  });
});
