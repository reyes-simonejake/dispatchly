/** The report mock must obey the API's access rules, and its totals must agree from one screen to the next. */
import type { CampaignReport, ImportAdSpendResult, InsightOverview, MoneyReport, OperationsReport } from "@dispatchly/shared";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addDays, reportToday } from "@/lib/insight-period";

let server: ReturnType<typeof setupServer>;
const ORIGIN = "http://localhost";
const ADMIN = "usr-morgan";
const MANAGER = "usr-dana";
const CREW = "usr-rosa";
const CITY = "city-santa-aurelia";
const OTHER_CITY = "city-port-marisol";
const today = reportToday(Date.now());
const PERIOD = `from=${addDays(today, -29)}&to=${today}`;

const call = async (method: string, path: string, persona: string, body?: unknown) => {
  const res = await fetch(`${ORIGIN}/api/v1/insights/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-demo-persona": persona },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};
const get = async <T>(path: string, persona = ADMIN) => (await call("GET", path, persona)).json as T;

beforeAll(async () => {
  for (const name of ["localStorage", "sessionStorage"]) {
    const store = new Map<string, string>();
    vi.stubGlobal(name, { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  }
  vi.stubGlobal("location", new URL(`${ORIGIN}/`));
  const { insightHandlers } = await import("./insights");
  server = setupServer(...insightHandlers);
  server.listen();
});
afterAll(() => server?.close());

const total = <T>(rows: T[], of: (r: T) => number) => rows.reduce((s, r) => s + of(r), 0);

describe("demo report totals", () => {
  it("cities, services and weeks each add up to the overview", async () => {
    const o = await get<InsightOverview>(`overview?${PERIOD}`);
    expect(o.current.jobsCompleted).toBeGreaterThan(0);
    for (const parts of [o.byCity, o.byService]) {
      for (const k of ["revenueMinor", "collectedMinor", "jobsCompleted", "leads", "booked"] as const) expect(total<(typeof parts)[number]>(parts, (r) => r[k])).toBe(o.current[k]);
    }
    for (const k of ["revenueMinor", "collectedMinor", "jobsCompleted"] as const) expect(total(o.byWeek, (w) => w[k])).toBe(o.current[k]);
  });

  it("the ad report earns what the overview earned, and its totals are its costed rows", async () => {
    const o = await get<InsightOverview>(`overview?${PERIOD}`);
    const c = await get<CampaignReport>(`campaigns?${PERIOD}`);
    expect(total(c.rows, (r) => r.revenueMinor)).toBe(o.current.revenueMinor);
    expect(total(c.rows, (r) => r.leads)).toBe(o.current.leads);
    expect(c.totals.spendMinor).toBe(total(c.rows, (r) => r.spendMinor ?? 0));
    // A cost that is not known is null with a reason, never zero.
    for (const r of c.rows) expect(r.spendMinor === null).toBe(r.noSpendReason !== null);
  });

  it("operations and money add up by city", async () => {
    const ops = await get<OperationsReport>(`operations?${PERIOD}`);
    for (const k of ["jobsPlanned", "jobsCancelled", "jobsStarted", "jobsStartedOnTime", "leads", "slaBreaches"] as const) expect(total(ops.byCity, (r) => r[k])).toBe(ops[k]);
    const money = await get<MoneyReport>("money");
    expect(total(money.byCity, (c) => c.outstandingMinor)).toBe(money.outstandingMinor);
    expect(total(money.ageing, (a) => a.amountMinor)).toBe(money.outstandingMinor);
    expect(total(money.byCity, (c) => c.payoutsDueMinor)).toBe(money.payoutsDueMinor);
  });
});

describe("demo report access", () => {
  it("refuses crew every report, and managers the import and export", async () => {
    for (const path of [`overview?${PERIOD}`, `campaigns?${PERIOD}`, `operations?${PERIOD}`, "money"]) expect((await call("GET", path, CREW)).status).toBe(403);
    expect((await call("GET", `conversions?${PERIOD}&platform=GOOGLE_ADS`, MANAGER)).status).toBe(403);
    expect((await call("POST", "ad-spend/import", MANAGER, { rows: [] })).status).toBe(403);
  });

  it("gives a manager only their city, even when they ask for another", async () => {
    const admin = await get<InsightOverview>(`overview?${PERIOD}&cityId=${CITY}`);
    const own = await get<InsightOverview>(`overview?${PERIOD}`, MANAGER);
    expect(own.byCity.map((c) => c.cityId)).toEqual([CITY]);
    expect(own.current).toEqual(admin.current);
    const other = await get<InsightOverview>(`overview?${PERIOD}&cityId=${OTHER_CITY}`, MANAGER);
    expect(other.byCity).toEqual([]);
    expect(other.current.revenueMinor).toBe(0);
    expect((await get<MoneyReport>("money", MANAGER)).byCity.map((c) => c.cityId)).toEqual([CITY]);
  });

  it("never shows a manager the cost of a company-wide ad, or another city's ad costs", async () => {
    const { rows, totals } = await get<CampaignReport>(`campaigns?${PERIOD}`, MANAGER);
    const shared = rows.filter((r) => r.campaignId !== null && r.cityId === null && r.noSpendReason !== "NOT_AN_AD");
    expect(shared.length).toBeGreaterThan(0);
    for (const r of shared) expect([r.noSpendReason, r.spendMinor, r.impressions, r.clicks]).toEqual(["SHARED", null, null, null]);
    for (const r of rows.filter((x) => x.cityId !== null)) expect(r.cityId).toBe(CITY);
    expect(totals.spendMinor).toBe(total(rows, (r) => r.spendMinor ?? 0));
  });
});

describe("demo ad cost import", () => {
  const row = (campaign: string, day: string) => ({ campaign, day, amountMinor: 12_345, impressions: 10, clicks: 1 });

  it("adds new days and replaces days already there", async () => {
    const rows = [row("deep-clean-spring", today), row("move-out-offer", today)];
    const first = (await call("POST", "ad-spend/import", ADMIN, { rows })).json as ImportAdSpendResult;
    expect(first).toEqual({ added: 2, replaced: 0 });
    expect((await call("POST", "ad-spend/import", ADMIN, { rows })).json).toEqual({ added: 0, replaced: 2 });
  });

  it("says which row names a campaign it does not know, or one that is not an ad", async () => {
    const unknown = await call("POST", "ad-spend/import", ADMIN, { rows: [row("deep-clean-spring", today), row("nope", today)] });
    expect([unknown.status, unknown.json.code, unknown.json.errors[0].path]).toEqual([422, "campaign_unknown", "rows.1.campaign"]);
    const notAd = await call("POST", "ad-spend/import", ADMIN, { rows: [row("refer-a-neighbour", today)] });
    expect([notAd.status, notAd.json.code, notAd.json.errors[0].path]).toEqual([422, "campaign_not_an_ad", "rows.0.campaign"]);
  });
});
