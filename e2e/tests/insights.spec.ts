/**
 * Phase 5 dashboards and ad results against the in-browser mock API (docs/INSIGHTS.md): overview, ads, jobs and crew, money owed,
 * filters kept in the address, every total equal on screen and in the API answer (cities and weeks adding up), city scope, roles,
 * ad cost import, conversion export, CSV downloads, empty, error and slow states, axe, 360 px and keyboard.
 * The clock is frozen at 2026-12-07, so "last 30 days" is 2026-11-08 to 2026-12-07. The real-API twin is real/insights.spec.ts.
 */
import { readFile } from "node:fs/promises";
import type { Download, Locator, Page } from "@playwright/test";
import { scan, settled } from "../fixtures/axe";
import { parseCsv } from "../fixtures/csv";
import { call } from "../fixtures/invoices-mock";
import type { PersonaKey } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

/** A cold dev server can take longer than the default to show the first screen. */
const loaded = expect.configure({ timeout: 30_000 });

const DAYS_30 = { from: "2026-11-08", to: "2026-12-07" };
const DAYS_7 = { from: "2026-12-01", to: "2026-12-07" };

const PATHS = ["/dashboard", "/dashboard/ads", "/dashboard/ads/import", "/dashboard/operations", "/dashboard/money"] as const;

interface Results { revenueMinor: number; collectedMinor: number; jobsCompleted: number; leads: number; booked: number; medianFirstResponseMinutes: number | null }
interface Overview {
  current: Results;
  waiting: { leads: number; late: number };
  byCity: (Results & { cityId: string })[];
  byService: (Results & { serviceId: string })[];
  byWeek: { weekStart: string; revenueMinor: number; collectedMinor: number; jobsCompleted: number }[];
}
interface AdRow { campaignId: string | null; name: string | null; channel: string; cityId: string | null; leads: number; booked: number; jobsCompleted: number; revenueMinor: number; spendMinor: number | null; noSpendReason: string | null }
interface Campaigns { rows: AdRow[]; totals: { spendMinor: number; adRevenueMinor: number; adLeads: number; adBooked: number } }
interface OpsCity { cityId: string; jobsPlanned: number; jobsCancelled: number; jobsStarted: number; jobsStartedOnTime: number; leads: number; slaBreaches: number }
interface Operations extends Omit<OpsCity, "cityId"> { byCity: OpsCity[]; crew: { userId: string; name: string; bookedMinutes: number; availableMinutes: number }[] }
interface Money {
  outstandingMinor: number;
  invoicesOutstanding: number;
  ageing: { bucket: string; amountMinor: number; invoices: number }[];
  byCity: { cityId: string; outstandingMinor: number; overdueMinor: number; payoutsDueMinor: number }[];
  payoutsDueMinor: number;
  payoutsDue: number;
}

const whole = (minor: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", maximumFractionDigits: 0 }).format(Math.round(minor / 100));
const sum = <T>(rows: T[], of: (r: T) => number) => rows.reduce((t, r) => t + of(r), 0);
/** "1284.50" in a CSV back to centavos. */
const minor = (text: string) => Math.round(Number(text) * 100);
const query = (q: Record<string, string>) => new URLSearchParams(q).toString();

async function api<T>(page: Page, report: string, q: Record<string, string> = {}, persona: PersonaKey = "admin") {
  const reply = await call<T>(page, "GET", `/api/v1/insights/${report}?${query(q)}`, persona);
  expect(reply.status, `${report} as ${persona}`).toBe(200);
  return reply.body;
}
async function reference(page: Page) {
  return (await call<{ cities: { id: string; name: string }[]; services: { id: string; name: string }[] }>(page, "GET", "/api/reference", "admin")).body;
}

const main = (page: Page) => page.getByRole("main");
const heading = (page: Page) => main(page).getByRole("heading", { level: 1 });
const idle = (page: Page) => loaded(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);

/** Opens a dashboard screen and waits for its content. */
async function open(page: Page, path: string) {
  await page.goto(path);
  await loaded(heading(page)).toBeVisible();
  await idle(page);
}

/** The value block of the tile (or verdict figure) with this label. */
const tile = (page: Page, label: string) => main(page).getByRole("definition").filter({ has: page.getByRole("link", { name: new RegExp(`^${label}:`) }) });
const card = (page: Page, title: string | RegExp) => main(page).getByRole("region", { name: title });
const period = (page: Page, name: string) => page.getByRole("group", { name: "Show numbers for" }).getByRole("button", { name, exact: true });

async function pick(page: Page, filter: "City" | "Service", option: string) {
  await page.getByRole("combobox", { name: filter }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(page.getByRole("combobox", { name: filter })).toContainText(option);
}

async function download(page: Page, button: Locator): Promise<{ file: Download; rows: Record<string, string>[]; header: string[]; text: string }> {
  const [file] = await Promise.all([page.waitForEvent("download"), button.click()]);
  const text = await readFile(await file.path(), "utf8");
  const { header, rows } = parseCsv(text);
  return { file, header, rows, text };
}
const csvButton = (page: Page, of: string) => main(page).getByRole("button", { name: `Download CSV of ${of}` });

/** The overview's tiles, comparison table and week table all say what the API says for `q`. */
async function overviewMatches(page: Page, q: Record<string, string>, persona: PersonaKey = "admin") {
  const report = await api<Overview>(page, "overview", q, persona);
  await idle(page);
  await loaded(tile(page, "Money earned")).toContainText(whole(report.current.revenueMinor));
  await expect(tile(page, "Money earned")).toContainText(`${whole(report.current.collectedMinor)} paid so far`);
  // The number is written twice (for the eyes, and for a screen reader).
  await expect(tile(page, "Jobs finished")).toHaveText(new RegExp(`^${report.current.jobsCompleted}${report.current.jobsCompleted}\\D`));
  if (report.current.leads) await expect(tile(page, "People who booked")).toContainText(`${report.current.booked} of ${report.current.leads} so far`);
  return report;
}

test.describe("overview: one set of numbers", () => {
  test("cities, services and weeks add up to the total, in the API answer, on screen and in the files", async ({ page }) => {
    await open(page, "/dashboard");
    const report = await overviewMatches(page, DAYS_30);
    const total = report.current.revenueMinor;
    expect(total, "the demo earns something in the last 30 days").toBeGreaterThan(0);
    for (const parts of [report.byCity, report.byService, report.byWeek]) {
      expect(sum<{ revenueMinor: number }>(parts, (r) => r.revenueMinor)).toBe(total);
      expect(sum<{ jobsCompleted: number }>(parts, (r) => r.jobsCompleted)).toBe(report.current.jobsCompleted);
      expect(sum<{ collectedMinor: number }>(parts, (r) => r.collectedMinor)).toBe(report.current.collectedMinor);
    }
    expect(sum(report.byCity, (r) => r.leads)).toBe(report.current.leads);

    const { cities } = await reference(page);
    const table = card(page, "Compare cities");
    for (const row of report.byCity) {
      const name = cities.find((c) => c.id === row.cityId)!.name;
      const onScreen = table.getByRole("row", { name: new RegExp(name) });
      await expect(onScreen).toContainText(whole(row.revenueMinor));
      await expect(onScreen.getByRole("cell").nth(1)).toHaveText(String(row.jobsCompleted));
    }
    const byCity = await download(page, csvButton(page, "cities compared"));
    expect(byCity.file.suggestedFilename()).toBe(`cities-${DAYS_30.from}-to-${DAYS_30.to}.csv`);
    expect(sum(byCity.rows, (r) => minor(r["Money earned (PHP)"]!))).toBe(total);
    expect(sum(byCity.rows, (r) => minor(r["Paid so far (PHP)"]!))).toBe(report.current.collectedMinor);

    await card(page, "Money coming in").getByRole("button", { name: "Table", exact: true }).click();
    const weeks = await download(page, csvButton(page, "money by week"));
    expect(weeks.rows.map((r) => [r["Week starting (Monday)"], minor(r["Earned (PHP)"]!), Number(r.Jobs)]).sort()).toEqual(
      report.byWeek.map((w) => [w.weekStart, w.revenueMinor, w.jobsCompleted]).sort(),
    );

    await card(page, "Compare cities").getByRole("button", { name: "By service" }).click();
    const byService = await download(page, csvButton(page, "services compared"));
    expect(sum(byService.rows, (r) => minor(r["Money earned (PHP)"]!))).toBe(total);
  });

  test("city, service and period live in the address and survive a reload and the other screens", async ({ page }) => {
    await open(page, "/dashboard");
    const { cities, services } = await reference(page);
    const city = cities.find((c) => c.name === "Port Marisol")!;
    const service = services[0]!;
    await pick(page, "City", city.name);
    await pick(page, "Service", service.name);
    await period(page, "7 days").click();
    await expect(page).toHaveURL(new RegExp(`city=${city.id}`));
    await expect(page).toHaveURL(new RegExp(`service=${service.id}`));
    await expect(page).toHaveURL(/range=7d/);
    const q = { ...DAYS_7, cityId: city.id, serviceId: service.id };
    const before = await overviewMatches(page, q);
    expect(before.byCity.map((r) => r.cityId)).toEqual([city.id]);

    await page.reload();
    await loaded(heading(page)).toBeVisible();
    await expect(page.getByRole("combobox", { name: "City" })).toContainText(city.name);
    await expect(page.getByRole("combobox", { name: "Service" })).toContainText(service.name);
    await expect(period(page, "7 days")).toHaveAttribute("aria-pressed", "true");
    await overviewMatches(page, q);

    const tabs = page.getByRole("navigation", { name: "Dashboard screens" });
    for (const name of ["Ads", "Jobs and crew", "Money owed", "Overview"]) {
      await tabs.getByRole("link", { name }).click();
      await expect(tabs.getByRole("link", { name })).toHaveAttribute("aria-current", "page");
      await expect(page).toHaveURL(new RegExp(`city=${city.id}`));
      await expect(page).toHaveURL(new RegExp(`service=${service.id}.*range=7d|range=7d.*service=${service.id}`));
    }
  });

  test("the back button returns to the same filters and the same figures", async ({ page }) => {
    await open(page, "/dashboard");
    await period(page, "90 days").click();
    await expect(page).toHaveURL(/range=90d/);
    const q = { from: "2026-09-09", to: "2026-12-07" };
    const report = await overviewMatches(page, q);
    await page.getByRole("navigation", { name: "Dashboard screens" }).getByRole("link", { name: "Ads" }).click();
    await expect(heading(page)).toHaveText("Which ads make money");
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard\?.*range=90d/);
    await expect(period(page, "90 days")).toHaveAttribute("aria-pressed", "true");
    await loaded(tile(page, "Money earned")).toContainText(whole(report.current.revenueMinor));

    // A city chosen by following its name in the comparison is a step of its own: back undoes it.
    const { cities } = await reference(page);
    await card(page, "Compare cities").getByRole("link", { name: /^Santa Aurelia/ }).click();
    await expect(page).toHaveURL(new RegExp(`city=${cities.find((c) => c.name === "Santa Aurelia")!.id}`));
    await page.goBack();
    await expect(page).not.toHaveURL(/city=/);
    await expect(page.getByRole("combobox", { name: "City" })).toContainText("All cities");
    await loaded(tile(page, "Money earned")).toContainText(whole(report.current.revenueMinor));
  });

  test("changing filters faster than the answers arrive ends on the last choice", async ({ page }) => {
    await open(page, "/dashboard");
    for (const name of ["7 days", "90 days", "This month", "30 days", "90 days", "7 days"]) await period(page, name).click();
    await expect(page).toHaveURL(/range=7d/);
    await overviewMatches(page, DAYS_7);
  });

  test("one day, the longest year, one day too many, and dates nobody can mean", async ({ page }) => {
    await open(page, "/dashboard");
    await period(page, "Dates").click();
    const first = page.getByLabel("First day");
    const last = page.getByLabel("Last day");
    const show = page.getByRole("button", { name: "Show these dates" });
    const choose = async (from: string, to: string) => {
      await first.fill(from);
      await last.fill(to);
      await show.click();
    };

    await choose("2026-12-04", "2026-12-04");
    await expect(page).toHaveURL(/from=2026-12-04&to=2026-12-04/);
    await overviewMatches(page, { from: "2026-12-04", to: "2026-12-04" });
    await expect(main(page)).toContainText("than the day before");

    // 2025-12-07 to 2026-12-07 is 366 days.
    await choose("2025-12-07", "2026-12-07");
    await expect(page).toHaveURL(/from=2025-12-07&to=2026-12-07/);
    await overviewMatches(page, { from: "2025-12-07", to: "2026-12-07" });

    await choose("2025-12-06", "2026-12-07");
    await expect(page.getByRole("alert")).toContainText("at most 366 days");
    await expect(page).toHaveURL(/from=2025-12-07/);
    const tooLong = await call<{ code: string }>(page, "GET", "/api/v1/insights/overview?from=2025-12-06&to=2026-12-07", "admin");
    expect(tooLong.status).toBe(400);

    await choose("2026-12-07", "2026-12-01");
    await expect(page.getByRole("alert")).toContainText("on or before");

    // The same nonsense typed into the address falls back to the last 30 days, and says nothing broken.
    await open(page, "/dashboard?range=custom&from=2025-01-01&to=2026-12-07");
    await expect(period(page, "30 days")).toHaveAttribute("aria-pressed", "true");
    await overviewMatches(page, DAYS_30);
    await expect(main(page)).not.toContainText(/NaN|Infinity|undefined/);
  });

  test("a period with nothing in it shows dashes and plain words, never NaN or a made-up zero share", async ({ page }) => {
    const q = "?range=custom&from=2020-01-01&to=2020-01-31";
    await open(page, `/dashboard${q}`);
    const report = await api<Overview>(page, "overview", { from: "2020-01-01", to: "2020-01-31" });
    expect(report.current).toMatchObject({ revenueMinor: 0, jobsCompleted: 0, leads: 0, medianFirstResponseMinutes: null });
    await expect(tile(page, "Money earned")).toContainText(whole(0));
    await expect(tile(page, "People who booked").getByRole("img", { name: "No data yet" })).toBeVisible();
    await expect(main(page)).toContainText("No money yet");
    await expect(main(page)).not.toContainText(/NaN|Infinity|undefined/);

    await open(page, `/dashboard/ads${q}`);
    await expect(main(page)).toContainText("No ad results in this period");
    await open(page, `/dashboard/operations${q}`);
    await expect(tile(page, "Started on time")).toContainText("No job has started in this period");
    await expect(tile(page, "Jobs cancelled")).toContainText("No jobs planned in this period");
    await expect(main(page)).not.toContainText(/NaN|Infinity|undefined/);
  });
});

/** The ad screen's headline figures and table say what the API says for `q`. */
async function adsMatch(page: Page, q: Record<string, string>, persona: PersonaKey = "admin") {
  const report = await api<Campaigns>(page, "campaigns", q, persona);
  await idle(page);
  const verdict = card(page, "Your return on ads");
  const figure = (term: string) => verdict.getByRole("term").filter({ hasText: term }).locator("xpath=following-sibling::dd[1]");
  if (report.totals.spendMinor) await loaded(figure("Ads cost")).toContainText(whole(report.totals.spendMinor));
  await loaded(figure("They earned")).toContainText(whole(report.totals.adRevenueMinor));
  await expect(figure("People asked")).toHaveText(new RegExp(`^${report.totals.adLeads}\\D`));
  await expect(figure("Booked")).toHaveText(new RegExp(`^${report.totals.adBooked}\\D`));
  const priced = report.rows.filter((r) => r.spendMinor !== null);
  expect(report.totals).toEqual({ spendMinor: sum(priced, (r) => r.spendMinor!), adRevenueMinor: sum(priced, (r) => r.revenueMinor), adLeads: sum(priced, (r) => r.leads), adBooked: sum(priced, (r) => r.booked) });
  return report;
}

test.describe("ads", () => {
  test("totals are the sum of the ads with a known cost; the table and the file say the same", async ({ page }) => {
    await open(page, "/dashboard/ads");
    const report = await adsMatch(page, DAYS_30);
    expect(report.totals.spendMinor).toBeGreaterThan(0);
    const file = await download(page, csvButton(page, "ad results"));
    expect(file.rows).toHaveLength(report.rows.length);
    expect(sum(file.rows, (r) => minor(r["Ad cost (PHP)"] || "0"))).toBe(report.totals.spendMinor);
    expect(sum(file.rows, (r) => minor(r["Money earned (PHP)"]!))).toBe(sum(report.rows, (r) => r.revenueMinor));
    expect(sum(file.rows, (r) => Number(r["People who asked"]))).toBe(sum(report.rows, (r) => r.leads));
    for (const row of file.rows) expect(Boolean(row["Ad cost (PHP)"]) !== Boolean(row["Why there is no cost"]), `${row["Ad or source"]}: a cost or a reason, not both`).toBe(true);

    // The money on the ad report is the money on the overview.
    const overview = await api<Overview>(page, "overview", DAYS_30);
    expect(sum(report.rows, (r) => r.revenueMinor)).toBe(overview.current.revenueMinor);
    expect(sum(report.rows, (r) => r.leads)).toBe(overview.current.leads);
    expect(sum(report.rows, (r) => r.jobsCompleted)).toBe(overview.current.jobsCompleted);
  });

  test("a company-wide ad loses its cost when one city is chosen, and every ad loses it when one service is", async ({ page }) => {
    await open(page, "/dashboard/ads");
    const { cities, services } = await reference(page);
    const city = cities.find((c) => c.name === "Santa Aurelia")!;
    await pick(page, "City", city.name);
    const oneCity = await adsMatch(page, { ...DAYS_30, cityId: city.id });
    const shared = oneCity.rows.filter((r) => r.noSpendReason === "SHARED");
    expect(shared.length, "the demo runs company-wide ads").toBeGreaterThan(0);
    expect(shared.every((r) => r.spendMinor === null)).toBe(true);
    await expect(main(page)).toContainText("Company-wide ad");

    await pick(page, "City", "All cities");
    await pick(page, "Service", services[0]!.name);
    const oneService = await adsMatch(page, { ...DAYS_30, serviceId: services[0]!.id });
    expect(oneService.totals.spendMinor).toBe(0);
    await expect(card(page, "Your return on ads")).toContainText("There is no ad cost to compare");
    await expect(main(page)).toContainText("Not split by service");
    await expect(main(page)).not.toContainText(/NaN|Infinity|₱0 back/);
  });
});

test.describe("jobs and crew, money owed", () => {
  test("the city rows add up to the tiles, and the files hold the API's figures", async ({ page }) => {
    await open(page, "/dashboard/operations");
    const report = await api<Operations>(page, "operations", DAYS_30);
    for (const key of ["jobsPlanned", "jobsCancelled", "jobsStarted", "jobsStartedOnTime", "leads", "slaBreaches"] as const) expect(sum(report.byCity, (c) => c[key]), key).toBe(report[key]);
    await expect(tile(page, "Started on time")).toContainText(`${report.jobsStartedOnTime} of ${report.jobsStarted} jobs started`);
    await expect(tile(page, "Jobs cancelled")).toContainText(`of ${report.jobsPlanned} planned`);
    await expect(tile(page, "Late first replies")).toContainText(`of ${report.leads} who asked`);
    const cities = await download(page, csvButton(page, "jobs and replies by city"));
    expect(sum(cities.rows, (r) => Number(r["Jobs planned"]))).toBe(report.jobsPlanned);
    expect(sum(cities.rows, (r) => Number(r.Cancelled))).toBe(report.jobsCancelled);
    expect(sum(cities.rows, (r) => Number(r["Jobs started"]))).toBe(report.jobsStarted);
    expect(sum(cities.rows, (r) => Number(r["Started on time"]))).toBe(report.jobsStartedOnTime);
    expect(sum(cities.rows, (r) => Number(r["Replied late"]))).toBe(report.slaBreaches);
    const crew = await download(page, csvButton(page, "how busy each person is"));
    const hours = (m: number) => String(Math.round(m / 6) / 10);
    expect(crew.rows.map((r) => [r.Person, r["Hours booked"], r["Hours they work"]])).toEqual(report.crew.map((p) => [p.name, hours(p.bookedMinutes), hours(p.availableMinutes)]));
  });

  test("what is owed adds up by age and by city, on screen, in the API answer and in the files", async ({ page }) => {
    await open(page, "/dashboard/money");
    const report = await api<Money>(page, "money");
    expect(report.outstandingMinor).toBeGreaterThan(0);
    for (const parts of [report.ageing.map((a) => a.amountMinor), report.byCity.map((c) => c.outstandingMinor)]) expect(sum(parts, (v) => v)).toBe(report.outstandingMinor);
    expect(sum(report.ageing, (a) => a.invoices)).toBe(report.invoicesOutstanding);
    expect(sum(report.byCity, (c) => c.payoutsDueMinor)).toBe(report.payoutsDueMinor);

    const owed = card(page, "What customers owe you");
    await expect(owed).toContainText(whole(report.outstandingMinor));
    await expect(owed).toContainText(`on ${report.invoicesOutstanding} invoice`);
    await expect(card(page, "What you owe your team")).toContainText(whole(report.payoutsDueMinor));

    const byAge = await download(page, csvButton(page, "money owed by how late"));
    expect(byAge.rows.map((r) => [Number(r.Invoices), minor(r["Amount (PHP)"]!)])).toEqual(report.ageing.map((a) => [a.invoices, a.amountMinor]));
    const byCity = await download(page, csvButton(page, "money owed by city"));
    expect(sum(byCity.rows, (r) => minor(r["Customers owe (PHP)"]!))).toBe(report.outstandingMinor);
    expect(sum(byCity.rows, (r) => minor(r["Approved pay not paid out (PHP)"]!))).toBe(report.payoutsDueMinor);
  });
});

test.describe("a city manager sees only their city", () => {
  test.use({ persona: "aurelia" });
  const OTHER_CITIES = /Port Marisol|Tanaw Bay|San Isidoro/;

  test("every dashboard screen and every report answer holds one city", async ({ page }) => {
    await open(page, "/dashboard");
    const { cities } = await reference(page);
    const own = cities.find((c) => c.name === "Santa Aurelia")!;
    await expect(page.getByRole("combobox", { name: "City" })).toHaveCount(0);
    const overview = await overviewMatches(page, DAYS_30, "aurelia");
    expect(overview.byCity.map((r) => r.cityId)).toEqual([own.id]);
    const everyone = await api<Overview>(page, "overview", DAYS_30);
    expect(overview.current.revenueMinor, "fewer than the whole company").toBeLessThan(everyone.current.revenueMinor);
    await expect(main(page)).not.toContainText(OTHER_CITIES);

    for (const path of ["/dashboard/ads", "/dashboard/operations", "/dashboard/money"]) {
      await open(page, path);
      await expect(main(page)).not.toContainText(OTHER_CITIES);
    }

    // Asking for another city, by address or by API, gives nothing of it.
    for (const other of cities.filter((c) => c.id !== own.id)) {
      const o = await api<Overview>(page, "overview", { ...DAYS_30, cityId: other.id }, "aurelia");
      expect(o.current).toMatchObject({ revenueMinor: 0, jobsCompleted: 0, leads: 0 });
      expect(o.byCity).toEqual([]);
      expect((await api<Campaigns>(page, "campaigns", { ...DAYS_30, cityId: other.id }, "aurelia")).rows).toEqual([]);
      expect((await api<Operations>(page, "operations", { ...DAYS_30, cityId: other.id }, "aurelia")).crew).toEqual([]);
      expect((await api<Money>(page, "money", { cityId: other.id }, "aurelia")).outstandingMinor).toBe(0);
    }
    const marisol = cities.find((c) => c.name === "Port Marisol")!;
    await open(page, `/dashboard?city=${marisol.id}`);
    await overviewMatches(page, DAYS_30, "aurelia");
    await expect(main(page)).not.toContainText(OTHER_CITIES);
  });

  test("no cost for a company-wide ad, no import, no export", async ({ page }) => {
    await open(page, "/dashboard/ads");
    const report = await adsMatch(page, DAYS_30, "aurelia");
    const owner = await api<Campaigns>(page, "campaigns", DAYS_30);
    const companyWide = owner.rows.filter((r) => r.campaignId && r.cityId === null).map((r) => r.campaignId);
    expect(companyWide.length).toBeGreaterThan(0);
    for (const row of report.rows.filter((r) => companyWide.includes(r.campaignId))) {
      expect([row.name, row.spendMinor]).toEqual([row.name, null]);
      if (row.channel !== "REFERRAL") expect(row.noSpendReason).toBe("SHARED");
    }
    const file = await download(page, csvButton(page, "ad results"));
    for (const row of file.rows.filter((r) => r["Where it runs"] === "All cities")) expect(row["Ad cost (PHP)"]).toBe("");
    await expect(page.getByRole("link", { name: "Add ad costs" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send results to ad platforms" })).toHaveCount(0);
    await page.goto("/dashboard/ads/import");
    await expect(page.getByRole("alert")).toContainText("You can’t open adding ad costs");
    await expect(page.getByLabel("Ad cost file")).toHaveCount(0);
    const post = await call(page, "POST", "/api/v1/insights/ad-spend/import", "aurelia", { rows: [{ campaign: "move-out-offer", day: "2026-12-05", amountMinor: 1 }] });
    expect(post.status).toBe(403);
    expect((await call(page, "GET", "/api/v1/insights/conversions?from=2026-11-08&to=2026-12-07&platform=GOOGLE_ADS", "aurelia")).status).toBe(403);
  });
});

for (const persona of ["staff", "sub"] as const) {
  test.describe(`${persona} has no dashboard`, () => {
    test.use({ persona });
    test("no link leads there, every address answers no access, and the API refuses", async ({ page }) => {
      await page.goto("/today");
      await loaded(heading(page)).toBeVisible();
      await expect(page.getByRole("link", { name: "Dashboard" })).toHaveCount(0);
      for (const path of PATHS) {
        await page.goto(path);
        await loaded(page.getByRole("alert").filter({ hasText: "You can’t open the Dashboard page" })).toBeVisible();
        await expect(main(page)).not.toContainText("₱");
      }
      for (const report of ["overview", "campaigns", "operations", "money", "conversions"]) {
        const reply = await call(page, "GET", `/api/v1/insights/${report}?${query({ ...DAYS_30, platform: "GOOGLE_ADS" })}`, persona);
        expect(reply.status, report).toBe(403);
      }
      const post = await call(page, "POST", "/api/v1/insights/ad-spend/import", persona, { rows: [] });
      expect(post.status).toBe(403);
    });
  });
}

// ───────────── ad cost import ─────────────

const csvFile = (lines: string[], name = "ad-costs.csv") => ({ name, mimeType: "text/csv", buffer: Buffer.from(lines.join("\r\n"), "utf8") });
const fileInput = (page: Page) => page.getByLabel("Ad cost file");
const done = (page: Page) => page.getByRole("status").filter({ hasText: /added, \d+ replaced/ });
const dayAfter = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const costOf = async (page: Page, campaign: string, from: string, to: string) =>
  (await api<Campaigns>(page, "campaigns", { from, to })).rows.find((r) => r.name === campaign)?.spendMinor ?? 0;

test.describe("ad cost import", () => {
  test("a good file is added, the campaign's cost changes, and sending it again only replaces", async ({ page }) => {
    await open(page, "/dashboard/ads/import");
    // The last two days have no cost yet in the demo.
    const before = await costOf(page, "Deep clean, spring", "2026-12-06", "2026-12-07");
    expect(before).toBe(0);
    const file = csvFile(["campaign,day,cost,impressions,clicks", 'deep-clean-spring,2026-12-06,"1,250.50",100,7', "deep-clean-spring,2026-12-07,0.05,,"]);
    await fileInput(page).setInputFiles(file);
    await expect(main(page)).toContainText("All 2 rows are ready: ₱1,250.55 of ad costs.");
    await page.getByRole("button", { name: "Add 2 rows" }).click();
    await expect(done(page)).toContainText("2 days added, 0 replaced");
    expect(await costOf(page, "Deep clean, spring", "2026-12-06", "2026-12-07")).toBe(125_055);

    await page.getByRole("button", { name: "Add another file" }).click();
    await fileInput(page).setInputFiles(file);
    await page.getByRole("button", { name: "Add 2 rows" }).click();
    await expect(done(page)).toContainText("0 days added, 2 replaced");
    expect(await costOf(page, "Deep clean, spring", "2026-12-06", "2026-12-07"), "sent twice is counted once").toBe(125_055);
    await page.getByRole("link", { name: "See the ad results" }).click();
    await expect(heading(page)).toHaveText("Which ads make money");
    await adsMatch(page, DAYS_30);
  });

  test("rows that are wrong are named by line, nothing can be sent, and the file of problems keeps them", async ({ page }) => {
    await open(page, "/dashboard/ads/import");
    await fileInput(page).setInputFiles(
      csvFile(["campaign,day,cost", "deep-clean-spring,2026-12-06,10", ",2026-12-06,10", "deep-clean-spring,12/06/2026,10", 'deep-clean-spring,2026-12-05,"1,5"', "deep-clean-spring,2026-02-30,-4", "deep-clean-spring,2026-12-06,11", "=2+5,2026-12-04,abc"]),
    );
    await expect(main(page)).toContainText("6 of 7 rows need fixing");
    await expect(page.getByRole("button", { name: "Add 7 rows" })).toBeDisabled();
    for (const words of ["The campaign name is empty.", "Write the day as YYYY-MM-DD", "Use a dot for centavos", "already on line 2"]) await expect(main(page)).toContainText(words);
    const problems = await download(page, csvButton(page, "rows in the file"));
    expect(problems.rows.filter((r) => r.Problem)).toHaveLength(6);
    // A cell from the file that a spreadsheet would run as a formula is made harmless.
    expect(problems.rows.find((r) => r.Line === "8")!.Campaign).toBe("'=2+5");

    for (const [lines, words] of [
      [[], "This file is empty."],
      [["campaign,cost", "a,1"], "Missing: day."],
      [["campaign,day,cost"], "no rows"],
    ] as const) {
      await fileInput(page).setInputFiles(csvFile([...lines]));
      await expect(page.getByRole("alert")).toContainText(words);
    }
  });

  test("a campaign that does not exist, and one that is not a paid ad, refuse the whole file", async ({ page }) => {
    await open(page, "/dashboard/ads/import");
    const before = await api<Campaigns>(page, "campaigns", DAYS_30);
    await fileInput(page).setInputFiles(csvFile(["campaign,day,cost", "deep-clean-spring,2026-12-06,10", "no-such-campaign,2026-12-06,10"]));
    await page.getByRole("button", { name: "Add 2 rows" }).click();
    await expect(page.getByRole("alert")).toContainText("Nothing was added. The rows to fix are at the top of the list.");
    await expect(main(page).getByRole("row", { name: /no-such-campaign/ })).toContainText("Fix this");
    await fileInput(page).setInputFiles(csvFile(["campaign,day,cost", "refer-a-neighbour,2026-12-06,10"]));
    await page.getByRole("button", { name: "Add 1 row" }).click();
    await expect(page.getByRole("alert")).toContainText("Nothing was added.");
    expect((await api<Campaigns>(page, "campaigns", DAYS_30)).totals.spendMinor).toBe(before.totals.spendMinor);
  });

  test("a long file goes in parts; a bad row in a later part says what was already saved", async ({ page }) => {
    await open(page, "/dashboard/ads/import");
    const start = "2026-01-01";
    const rows = Array.from({ length: 320 }, (_, i) => `deep-clean-spring,${dayAfter(start, i)},10.00`);
    const end = dayAfter(start, 319);
    await fileInput(page).setInputFiles(csvFile(["campaign,day,cost", ...rows]));
    await expect(main(page)).toContainText("All 320 rows are ready: ₱3,200.00");
    await expect(main(page)).toContainText("Showing 50 of 320 rows");
    await page.getByRole("button", { name: "Add 320 rows" }).click();
    await expect(done(page)).toContainText(/\d+ days added, \d+ replaced/);
    expect(await costOf(page, "Deep clean, spring", start, end)).toBe(320_000);

    await page.getByRole("button", { name: "Add another file" }).click();
    const broken = rows.map((r, i) => (i === 200 ? r.replace("deep-clean-spring", "typo") : r.replace("10.00", "20.00")));
    await fileInput(page).setInputFiles(csvFile(["campaign,day,cost", ...broken]));
    await page.getByRole("button", { name: "Add 320 rows" }).click();
    await expect(page.getByRole("alert")).toContainText("The first 150 rows were saved.");
    await expect(main(page).getByRole("row", { name: /typo/ })).toContainText("Fix this");
    expect(await costOf(page, "Deep clean, spring", start, end)).toBe(150 * 2_000 + 170 * 1_000);
  });
});

// ───────────── conversion export ─────────────

test.describe("conversion export", () => {
  for (const platform of ["GOOGLE_ADS", "META_ADS"] as const) {
    test(`${platform}: the file holds the click, the time, the value and nothing about the customer`, async ({ page }) => {
      await open(page, "/dashboard/ads?range=90d");
      const q = { from: "2026-09-09", to: "2026-12-07" };
      const rows = (await call<{ clickId: string; convertedAt: string; valueMinor: number; jobReference: string }[]>(page, "GET", `/api/v1/insights/conversions?${query({ ...q, platform })}`, "admin")).body;
      expect(rows.length, "the demo has paid jobs from this platform").toBeGreaterThan(0);
      await page.getByRole("button", { name: "Send results to ad platforms" }).click();
      const dialog = page.getByRole("dialog", { name: "Send results to ad platforms" });
      if (platform === "META_ADS") {
        await dialog.getByRole("combobox", { name: "Where the file is going" }).click();
        await page.getByRole("option", { name: "Facebook and Instagram (Meta)" }).click();
      }
      const out = await download(page, dialog.getByRole("button", { name: "Download the file" }));
      await expect(dialog).toContainText(`Downloaded ${rows.length} job`);
      expect(out.file.suggestedFilename()).toBe(`${platform === "GOOGLE_ADS" ? "google-ads" : "meta"}-conversions-${q.from}-to-${q.to}.csv`);
      expect(out.header).toEqual(
        platform === "GOOGLE_ADS"
          ? ["Google Click ID", "Conversion Name", "Conversion Time", "Conversion Value", "Conversion Currency"]
          : ["event_name", "event_time", "fbc", "value", "currency", "order_id"],
      );
      expect(out.rows).toHaveLength(rows.length);
      expect(sum(out.rows, (r) => minor((r["Conversion Value"] ?? r.value)!))).toBe(sum(rows, (r) => r.valueMinor));
      for (const [i, r] of rows.entries()) {
        const line = out.rows[i]!;
        if (platform === "GOOGLE_ADS") {
          expect(line["Google Click ID"]).toBe(r.clickId);
          // Philippine wall-clock time with its offset: the same instant.
          expect(Date.parse(line["Conversion Time"]!.replace(" ", "T").replace("+0800", "+08:00"))).toBe(Math.floor(Date.parse(r.convertedAt) / 1000) * 1000);
        } else {
          expect(line.order_id).toBe(r.jobReference);
          expect(Number(line.event_time)).toBe(Math.floor(Date.parse(r.convertedAt) / 1000));
          expect(line.fbc).toMatch(new RegExp(`^fb\\.1\\.\\d+\\.${r.clickId}$`));
        }
      }
      const customers = (await call<{ name: string; phone: string; email: string | null }[]>(page, "GET", "/api/customers", "admin")).body;
      expect(customers.length).toBeGreaterThan(5);
      for (const c of customers) for (const secret of [c.name, c.phone, c.email]) if (secret) expect(out.text).not.toContain(secret);
    });
  }

  test("dates with nothing to send say so and make no file; too long a period is refused", async ({ page }) => {
    await open(page, "/dashboard/ads");
    await page.getByRole("button", { name: "Send results to ad platforms" }).click();
    const dialog = page.getByRole("dialog");
    let files = 0;
    page.on("download", () => files++);
    await dialog.getByLabel("Finished from").fill("2020-01-01");
    await dialog.getByLabel("Finished to").fill("2020-01-31");
    await dialog.getByRole("button", { name: "Download the file" }).click();
    await expect(dialog).toContainText("there is no file");
    await dialog.getByLabel("Finished to").fill("2026-12-07");
    await dialog.getByRole("button", { name: "Download the file" }).click();
    await expect(dialog).toContainText("at most 366 days");
    expect(files).toBe(0);
  });
});

// ───────────── states ─────────────

const SCREEN_WORDS = [
  ["/dashboard", "your dashboard"],
  ["/dashboard/ads", "your ad results"],
  ["/dashboard/operations", "jobs and crew"],
  ["/dashboard/money", "money owed"],
] as const;

test.describe("server error", () => {
  test.use({ scenario: "error" });
  test("every screen says what failed and offers to try again", async ({ page }) => {
    for (const [path, what] of SCREEN_WORDS) {
      await page.goto(path);
      const alert = page.getByRole("alert").filter({ hasText: `We couldn’t load ${what}` });
      await loaded(alert).toBeVisible();
      await expect(alert.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(main(page)).not.toContainText(/₱|NaN|undefined/);
    }
  });
});

test.describe("empty business", () => {
  test.use({ scenario: "empty" });
  test("every screen explains itself", async ({ page }) => {
    for (const [path, words] of [
      ["/dashboard", "Nothing has happened in all cities yet"],
      ["/dashboard/ads", "No ad results in this period"],
      ["/dashboard/operations", "No one on the team yet"],
      ["/dashboard/money", "Nobody owes you anything"],
    ] as const) {
      await open(page, path);
      await loaded(main(page)).toContainText(words);
      await expect(main(page)).not.toContainText(/NaN|Infinity|undefined/);
    }
  });
});

test.describe("slow server", () => {
  test.use({ scenario: "slow" });
  test("every screen shows it is loading, then the figures; a filter change keeps the old ones meanwhile", async ({ page }) => {
    for (const [path, what] of SCREEN_WORDS) {
      await page.goto(path);
      const loading = page.getByRole("status").filter({ hasText: /^Loading/ });
      await loaded(loading.first()).toBeVisible();
      await idle(page);
      await expect(page.getByRole("alert").filter({ hasText: what })).toHaveCount(0);
    }
    await open(page, "/dashboard");
    const money = tile(page, "Money earned");
    await expect(money).toContainText("₱");
    await period(page, "90 days").click();
    await expect(money).toBeVisible();
    await expect(main(page).locator("[aria-busy=true]")).toHaveCount(1);
    await loaded(main(page).locator("[aria-busy=true]")).toHaveCount(0);
  });
});

// ───────────── accessibility, small screen, keyboard ─────────────

const FILE = csvFile(["campaign,day,cost", "deep-clean-spring,2026-12-06,10", "a-campaign-name-that-goes-on-and-on-without-a-single-space-to-break-it-anywhere-at-all-2026,12/06/2026,x"]);

/** Each screen and dialog, ready to be looked at. */
async function states(page: Page, look: (where: string) => Promise<void>) {
  for (const path of PATHS) {
    await open(page, path);
    await look(path);
  }
  await open(page, "/dashboard/ads/import");
  await fileInput(page).setInputFiles(FILE);
  await expect(main(page)).toContainText("need fixing");
  await look("import with a file");
  await open(page, "/dashboard/ads");
  await page.getByRole("button", { name: "Send results to ad platforms" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await look("export dialog");
  await open(page, "/dashboard?revenue=table&table=sources&compare=service");
  await loaded(page.getByRole("table", { name: "Where customers found us" }).or(page.getByRole("list", { name: "Where customers found us" }))).toBeVisible();
  await look("overview, tables");
  await open(page, "/dashboard?range=custom&from=2026-11-01&to=2026-11-30");
  await look("overview, own dates");
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`axe, ${theme}`, () => {
    test.use({ theme });
    test("no violations on any dashboard screen or dialog", async ({ page }) => {
      test.slow();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await states(page, async (where) => {
        await expect(page.locator("html")).toHaveClass(theme === "dark" ? /dark/ : /^(?!.*dark).*$/);
        await settled(page);
        expect.soft(await scan(page), `${theme}: ${where}`).toEqual([]);
      });
    });
  });
}

test.describe("360px", () => {
  test.use({ viewport: { width: 360, height: 800 } });
  test("nothing scrolls sideways", async ({ page }) => {
    test.slow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await states(page, async (where) => {
      await settled(page);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${where}: page`).toBeLessThanOrEqual(0);
      for (const d of await page.getByRole("dialog").all()) expect.soft(await d.evaluate((el) => el.scrollWidth - el.clientWidth), `${where}: dialog`).toBeLessThanOrEqual(0);
    });
  });
});

test.describe("keyboard only", () => {
  test("screens, filters, the chart, a file download and the export dialog", async ({ page }) => {
    await open(page, "/dashboard");
    const press = async (target: Locator, key = "Enter") => {
      await target.focus();
      await expect(target).toBeFocused();
      await page.keyboard.press(key);
    };
    await press(period(page, "7 days"));
    await expect(page).toHaveURL(/range=7d/);
    // On purpose without waiting: a city chosen right after a period once dropped the period.

    await press(page.getByRole("combobox", { name: "City" }));
    await expect(page.getByRole("option", { name: "All cities" })).toBeFocused();
    // The cities arrive after the list can first be opened; arrows pressed before then go nowhere.
    await expect(page.getByRole("option")).not.toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option").nth(1)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/city=/);
    await expect(page.getByRole("combobox", { name: "City" })).toBeFocused();
    await expect(page).toHaveURL(/range=7d/);

    await idle(page);
    const chart = page.getByRole("group", { name: /^Money per week/ });
    await chart.focus();
    await page.keyboard.press("ArrowRight");
    await expect(card(page, "Money coming in")).toContainText(/paid, .*not paid yet/);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/jobs\?seg=done&from=/);
    await page.goBack();
    await expect(page).toHaveURL(/range=7d/);

    const [file] = await Promise.all([page.waitForEvent("download"), press(csvButton(page, "cities compared").or(csvButton(page, "services compared")).first())]);
    expect(file.suggestedFilename()).toMatch(/\.csv$/);

    await press(page.getByRole("navigation", { name: "Dashboard screens" }).getByRole("link", { name: "Ads" }));
    await expect(heading(page)).toHaveText("Which ads make money");
    const send = page.getByRole("button", { name: "Send results to ad platforms" });
    await press(send);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(send).toBeFocused();
  });
});
