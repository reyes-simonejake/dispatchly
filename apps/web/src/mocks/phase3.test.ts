/** The Phase 3 mock must answer in the contract's shapes, and the crew shapes must hold no money or customer data. */
import { CrewJobDetail, CrewJobView, CustomerAddress, JobDetail, JobSummary, PriceListItem, PublicQuote, Quote } from "@dispatchly/shared";
import { beforeAll, describe, expect, it, vi } from "vitest";

function asUuids<T>(value: T): T {
  const ids = new Map<string, string>();
  return JSON.parse(JSON.stringify(value), (key, v: unknown) => {
    if (typeof v !== "string" || !/^(id|[a-z]+(Id|ById))$/i.test(key)) return v;
    if (!ids.has(v)) ids.set(v, `00000000-0000-4000-8000-${String(ids.size).padStart(12, "0")}`);
    return ids.get(v);
  }) as T;
}

let mod: typeof import("./phase3");
let data: typeof import("./phase3-data");
let dbMod: typeof import("./db");

beforeAll(async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  dbMod = await import("./db");
  mod = await import("./phase3");
  data = await import("./phase3-data");
});

describe("phase 3 mock follows the contract", () => {
  it("jobs parse as JobSummary and JobDetail", () => {
    const jobs = dbMod.getDb().jobs.slice(0, 25);
    expect(jobs.length).toBeGreaterThan(0);
    for (const j of jobs) {
      JobSummary.parse(asUuids(mod.summaryOf(j)));
      JobDetail.parse(asUuids(mod.detailOf(j, "usr-rosa")));
    }
  });

  it("crew views parse strictly: no price, customer or other crew can slip in", () => {
    for (const j of dbMod.getDb().jobs.slice(0, 25)) {
      const view = mod.crewViewOf(j);
      CrewJobView.parse(asUuids(view));
      CrewJobDetail.parse(asUuids(mod.crewDetailOf(j, "usr-rosa")));
      expect(JSON.stringify(view)).not.toContain(j.customerName);
      expect(Object.keys(view)).not.toContain("priceMinor");
    }
  });

  it("hides the address outside the SEC-32 window and never leaks a part of it", () => {
    const views = dbMod.getDb().jobs.slice(0, 80).map((j) => mod.crewViewOf(j));
    const hidden = views.filter((v) => !v.site.visible);
    expect(hidden.length).toBeGreaterThan(0);
    expect(views.some((v) => v.site.visible)).toBe(true);
    for (const v of hidden) expect(v.address).toBeNull();
    for (const v of views.filter((x) => x.site.visible)) expect(v.address).not.toBeNull();
  });

  it("every seeded quote shows to customers in the public shape, and totals add up", () => {
    const quotes = data.getP3().quotes;
    expect(quotes.length).toBeGreaterThan(4);
    for (const q of quotes) {
      PublicQuote.parse(mod.publicOf(q));
      expect(q.depositMinor + q.balanceMinor).toBe(q.totalMinor);
    }
    const expired = quotes.find((q) => q.publicToken === "demo-expired");
    expect(expired && mod.publicOf(expired).status).toBe("EXPIRED");
    expect(expired && mod.publicOf(expired).canRespond).toBe(false);
  });

  it("finds clashes: a double booking, time off, and a time outside working hours", () => {
    const j = dbMod.getDb().jobs.find((x) => x.assigneeId && x.status === "SCHEDULED")!;
    const start = Date.parse(j.startsAt);
    expect(mod.findConflicts([j.assigneeId], start, start + 3_600_000).some((c) => c.kind === "DOUBLE_BOOKED")).toBe(true);
    const off = data.getP3().timeOff[0]!;
    expect(mod.findConflicts([off.userId], Date.parse(off.startsAt) + 3_600_000, Date.parse(off.startsAt) + 7_200_000).some((c) => c.kind === "TIME_OFF")).toBe(true);
    const night = new Date(start);
    night.setHours(23, 0, 0, 0);
    expect(mod.findConflicts(["usr-kofi"], night.getTime(), night.getTime() + 3_600_000).some((c) => c.kind === "OUTSIDE_HOURS")).toBe(true);
  });

  it("ranks free people first and explains each suggestion in words", () => {
    const j = dbMod.getDb().jobs.find((x) => x.assigneeId && x.status === "SCHEDULED")!;
    const start = Date.parse(j.startsAt);
    const list = mod.suggestCrew(j.cityId, j.serviceId, start, start + 7_200_000);
    expect(list.length).toBeGreaterThan(0);
    const firstBusy = list.findIndex((s) => !s.isFree);
    if (firstBusy >= 0) expect(list.slice(firstBusy).every((s) => !s.isFree)).toBe(true);
    for (const s of list) expect(s.explanation.length).toBeGreaterThan(20);
  });

  it("the price list and saved addresses answer in the contract's shapes", () => {
    const db = dbMod.getDb();
    const items = db.services.flatMap((svc) => mod.priceItemsFor(svc.id));
    expect(items.length).toBeGreaterThan(db.services.length - 1);
    for (const i of items) PriceListItem.parse(asUuids(i));
    const withJobs = db.customers.find((c) => db.jobs.some((j) => j.customerName === c.name));
    const addresses = mod.addressesOf(withJobs!.id);
    expect(addresses.length).toBeGreaterThan(0);
    for (const a of addresses) CustomerAddress.parse(asUuids(a));
    expect(mod.addressesOf("no-such-customer")).toEqual([]);
  });

  it("staff quotes carry the service and parse as Quote", () => {
    for (const q of data.getP3().quotes) {
      const { serviceId, bookedJobId: _b, ...rest } = q;
      Quote.parse(asUuids({ ...rest, service: { id: serviceId, name: "Cleaning" } }));
    }
  });

  it("hands out working windows for the next two weeks, none on Sundays", () => {
    const windows = mod.demoWorkingWindows();
    expect(windows.length).toBeGreaterThanOrEqual(12);
    for (const w of windows) {
      expect(Date.parse(w.endsAt)).toBeGreaterThan(Date.parse(w.startsAt));
      expect(new Date(w.startsAt).getDay()).not.toBe(0);
    }
  });
});
