/**
 * Phase 5 dashboards against the real API and the seeded database: the screens show the API's numbers, the API's numbers match
 * totals worked out here from the raw rows with this file's own SQL (the exit checklist's "hand-calculated totals"), an ad cost
 * import changes the campaign's cost, and a city manager signing in after the owner sees nothing of another city (demo step 11).
 *
 * The seed's history is around March to June 2026, so every period here is a fixed set of dates. No money figure is written down:
 * all of them are read from the API or added up from rows, so the file holds for any seed.
 */
import { randomInt } from "node:crypto";
import { type APIRequestContext, type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { closeOwner, ownerRows } from "../fixtures/jobs";
import { API_URL, apiToken, bearer, CITY, newContext, signIn, STAFF_A, submitSignIn, USERS } from "../fixtures/real";

const MAY = { from: "2026-05-02", to: "2026-05-31" };
const APRIL = { from: "2026-04-01", to: "2026-04-30" };
/** After the seed's last ad cost, so an import here adds to nothing and a rerun only replaces. */
const IMPORT_DAY = "2026-06-20";

interface Results { revenueMinor: number; collectedMinor: number; jobsCompleted: number; leads: number; booked: number }
interface Overview { current: Results; waiting: { leads: number; late: number }; byCity: (Results & { cityId: string })[]; byWeek: Results[] }
interface AdRow { campaignId: string | null; name: string | null; cityId: string | null; revenueMinor: number; spendMinor: number | null; noSpendReason: string | null }
interface Campaigns { rows: AdRow[]; totals: { spendMinor: number; adRevenueMinor: number; adLeads: number; adBooked: number } }
interface Operations { jobsPlanned: number; jobsStarted: number; jobsStartedOnTime: number; jobsCancelled: number; leads: number; slaBreaches: number; crew: { name: string }[] }
interface Money { outstandingMinor: number; invoicesOutstanding: number; payoutsDueMinor: number; byCity: { cityId: string; outstandingMinor: number; payoutsDueMinor: number }[] }

const whole = (minor: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", maximumFractionDigits: 0 }).format(Math.round(minor / 100));
const query = (q: Record<string, string>) => new URLSearchParams(q).toString();
const custom = (p: { from: string; to: string }) => query({ range: "custom", ...p });

let api: APIRequestContext;
const tokens: Record<string, string> = {};
async function report<T>(who: string, name: string, q: Record<string, string> = {}): Promise<T> {
  tokens[who] ??= await apiToken(api, who);
  const response = await api.get(`${API_URL}/insights/${name}?${query(q)}`, { headers: bearer(tokens[who]!) });
  expect(response.status(), `${name} as ${who}`).toBe(200);
  return (await response.json()) as T;
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.7` } });
  const probe = await api.get(`${API_URL}/insights/overview?${query(MAY)}`);
  test.skip(probe.status() === 404, "this API has no dashboard reports yet");
});
test.afterAll(async () => {
  await api?.dispose();
  await closeOwner();
});

const main = (page: Page) => page.getByRole("main");
const heading = (page: Page) => main(page).getByRole("heading", { level: 1 });
const tile = (page: Page, label: string) => main(page).getByRole("definition").filter({ has: page.getByRole("link", { name: new RegExp(`^${label}:`) }) });
const card = (page: Page, title: string) => main(page).getByRole("region", { name: title });
const idle = (page: Page) => expect(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
const tab = (page: Page, name: string): Locator => page.getByRole("navigation", { name: "Dashboard screens" }).getByRole("link", { name });

async function signedIn(browser: Browser, email: string, path: string) {
  const context = await newContext(browser);
  const page = await context.newPage();
  await signIn(page, email, path);
  await expect(heading(page)).toBeVisible();
  await idle(page);
  return page;
}

// ───────────── hand calculation, from the raw rows ─────────────

/** Philippine calendar day of a stored instant. */
const day = (column: string) => `((${column}) at time zone 'Asia/Manila')::date`;
const between = (column: string) => `${day(column)} between $1::date and $2::date`;

/** Per city: money, jobs, people and bookings of a period, and what is owed now. Written apart from the API's queries. */
async function byHand(period: { from: string; to: string }) {
  const jobs = await ownerRows<{ cityId: string; jobs: number; revenue: number; collected: number }>(
    `with done as (
       select j."cityId",
         coalesce(
           (select i."subtotalMinor" - i."discountMinor" from invoices i where i."jobId" = j.id and i.status <> 'VOID'),
           (select q."subtotalMinor" - q."discountMinor" from bookings b join quotes q on q.id = b."quoteId" where b.id = j."bookingId"),
           0)::numeric as value,
         coalesce((select least(greatest(i."paidMinor", 0), i."totalMinor")::numeric / nullif(i."totalMinor", 0)
                   from invoices i where i."jobId" = j.id and i.status <> 'VOID'), 0) as paid_share
       from jobs j
       where j."deletedAt" is null and j.status in ('DONE', 'PAID') and ${between('j."completedAt"')})
     select "cityId", count(*)::int as jobs, sum(value)::float8 as revenue, sum(round(value * paid_share))::float8 as collected from done group by 1`,
    period.from,
    period.to,
  );
  const leads = await ownerRows<{ cityId: string; leads: number; booked: number }>(
    `select "cityId", count(*)::int as leads, count(*) filter (where status = 'BOOKED')::int as booked
     from leads where "deletedAt" is null and ${between('"createdAt"')} group by 1`,
    period.from,
    period.to,
  );
  return { jobs, leads };
}

async function owedByHand() {
  const invoices = await ownerRows<{ cityId: string; owed: number; n: number }>(
    `select "cityId", sum("totalMinor" - "paidMinor")::float8 as owed, count(*)::int as n from invoices where status in ('SENT', 'PART_PAID') and "totalMinor" > "paidMinor" group by 1`,
  );
  const pay = await ownerRows<{ cityId: string; due: number }>(`select "cityId", sum("payoutMinor")::float8 as due from pay_statements where status = 'APPROVED' group by 1`);
  return { invoices, pay };
}

const add = <T>(rows: T[], of: (r: T) => number) => rows.reduce((t, r) => t + of(r), 0);

for (const period of [MAY, APRIL]) {
  test(`the reports match totals added up from the raw rows, ${period.from} to ${period.to}, for the owner and a city manager`, async () => {
    const hand = await byHand(period);
    const owed = await owedByHand();
    for (const [who, city] of [[USERS.admin, null], [USERS.managerA, CITY.santaAurelia]] as const) {
      const mine = <T extends { cityId: string }>(rows: T[]) => rows.filter((r) => city === null || r.cityId === city);
      const o = await report<Overview>(who, "overview", period);
      expect(o.current, who).toMatchObject({
        revenueMinor: add(mine(hand.jobs), (r) => r.revenue),
        collectedMinor: add(mine(hand.jobs), (r) => r.collected),
        jobsCompleted: add(mine(hand.jobs), (r) => r.jobs),
        leads: add(mine(hand.leads), (r) => r.leads),
        booked: add(mine(hand.leads), (r) => r.booked),
      });
      expect(o.current.jobsCompleted, "the period has work in it").toBeGreaterThan(0);
      for (const row of o.byCity) {
        expect(row.revenueMinor).toBe(hand.jobs.find((r) => r.cityId === row.cityId)?.revenue ?? 0);
        expect(row.leads).toBe(hand.leads.find((r) => r.cityId === row.cityId)?.leads ?? 0);
      }
      expect(add(o.byCity, (r) => r.revenueMinor)).toBe(o.current.revenueMinor);
      expect(add(o.byWeek, (r) => r.revenueMinor)).toBe(o.current.revenueMinor);

      const money = await report<Money>(who, "money");
      expect(money.outstandingMinor).toBe(add(mine(owed.invoices), (r) => r.owed));
      expect(money.invoicesOutstanding).toBe(add(mine(owed.invoices), (r) => r.n));
      expect(money.payoutsDueMinor).toBe(add(mine(owed.pay), (r) => r.due));

      // Ad cost: a manager is told their own city's campaigns and nothing of a company-wide one.
      const ads = await report<Campaigns>(who, "campaigns", period);
      const costs = await ownerRows<{ id: string; cityId: string | null; cost: number }>(
        `select c.id, c."cityId", coalesce(sum(s."amountMinor"), 0)::float8 as cost from campaigns c join ad_spends s on s."campaignId" = c.id and s.day between $1::date and $2::date group by 1, 2`,
        period.from,
        period.to,
      );
      expect(ads.totals.spendMinor, who).toBe(add(costs.filter((c) => city === null || c.cityId === city), (c) => c.cost));
    }
  });
}

// ───────────── the screens ─────────────

async function screensMatch(page: Page, who: string, period: { from: string; to: string }) {
  const o = await report<Overview>(who, "overview", period);
  await expect(tile(page, "Money earned")).toContainText(whole(o.current.revenueMinor));
  await expect(tile(page, "Money earned")).toContainText(`${whole(o.current.collectedMinor)} paid so far`);
  await expect(tile(page, "Jobs finished")).toHaveText(new RegExp(`^${o.current.jobsCompleted}${o.current.jobsCompleted}\\D`));
  await expect(tile(page, "People who booked")).toContainText(`${o.current.booked} of ${o.current.leads} so far`);
  const cities = await ownerRows<{ id: string; name: string }>(`select id, name from cities`);
  if (o.byCity.length > 1) {
    for (const row of o.byCity) {
      await expect(card(page, "Compare cities").getByRole("row", { name: new RegExp(cities.find((c) => c.id === row.cityId)!.name) })).toContainText(whole(row.revenueMinor));
    }
  }
  // The waiting card's city lines add up to its headline.
  const waiting = card(page, "People waiting for a reply");
  await expect(waiting.getByRole("paragraph").first()).toContainText(String(o.waiting.leads));
  if (o.waiting.leads) await expect(async () => {
    const lines = await waiting.getByRole("listitem").allInnerTexts();
    expect(add(lines, (t) => Number(/(\d+) waiting/.exec(t)?.[1] ?? 0))).toBe(o.waiting.leads);
  }).toPass();

  await tab(page, "Ads").click();
  await expect(heading(page)).toHaveText("Which ads make money");
  await idle(page);
  const ads = await report<Campaigns>(who, "campaigns", period);
  const verdict = card(page, "Your return on ads");
  await expect(verdict).toContainText(whole(ads.totals.adRevenueMinor));
  await expect(verdict).toContainText(whole(ads.totals.spendMinor));
  for (const row of ads.rows.filter((r) => r.name)) {
    const line = main(page).getByRole("table", { name: "Ad results" }).getByRole("row", { name: new RegExp(row.name!) });
    await expect(line).toContainText(whole(row.revenueMinor));
    if (row.spendMinor !== null) await expect(line).toContainText(whole(row.spendMinor));
    else await expect(line).toContainText(row.noSpendReason === "NOT_AN_AD" ? "Costs nothing" : "Company-wide ad");
  }

  await tab(page, "Jobs and crew").click();
  await expect(heading(page)).toHaveText("Jobs and crew");
  await idle(page);
  const ops = await report<Operations>(who, "operations", period);
  await expect(tile(page, "Started on time")).toContainText(`${ops.jobsStartedOnTime} of ${ops.jobsStarted} jobs started`);
  await expect(tile(page, "Jobs cancelled")).toContainText(`of ${ops.jobsPlanned} planned`);
  await expect(tile(page, "Late first replies")).toContainText(`of ${ops.leads} who asked`);
  for (const person of ops.crew) await expect(card(page, "How busy each person is").getByText(person.name)).toBeVisible();

  await tab(page, "Money owed").click();
  await expect(heading(page)).toHaveText("Money owed");
  await idle(page);
  const money = await report<Money>(who, "money");
  await expect(card(page, "What customers owe you")).toContainText(whole(money.outstandingMinor));
  await expect(card(page, "What customers owe you")).toContainText(`on ${money.invoicesOutstanding} invoice`);
  await expect(card(page, "What you owe your team")).toContainText(whole(money.payoutsDueMinor));
}

for (const [label, who] of [["the owner", USERS.admin], ["a city manager", USERS.managerA]] as const) {
  test(`every screen shows ${label} the API's numbers`, async ({ browser }) => {
    const page = await signedIn(browser, who, `/dashboard?${custom(MAY)}`);
    await screensMatch(page, who, MAY);
    await page.context().close();
  });
}

test("the owner imports ad costs on screen and that campaign's cost changes", async ({ browser }) => {
  const [campaign] = await ownerRows<{ name: string; utm: string }>(`select name, "utmCampaign" as utm from campaigns where channel in ('GOOGLE_ADS', 'META_ADS') and "cityId" = $1::uuid limit 1`, CITY.santaAurelia);
  const period = { from: IMPORT_DAY, to: IMPORT_DAY };
  const cost = async (who: string) => (await report<Campaigns>(who, "campaigns", period)).rows.find((r) => r.name === campaign!.name)?.spendMinor ?? 0;
  const before = await cost(USERS.admin);
  let pesos = randomInt(100, 900_000);
  if (pesos * 100 === before) pesos += 1;

  const page = await signedIn(browser, USERS.admin, "/dashboard/ads/import");
  await page.getByLabel("Ad cost file").setInputFiles({ name: "costs.csv", mimeType: "text/csv", buffer: Buffer.from(`campaign,day,cost\r\n${campaign!.utm},${IMPORT_DAY},${pesos}.25\r\n`) });
  await page.getByRole("button", { name: "Add 1 row" }).click();
  await expect(page.getByRole("status").filter({ hasText: /added, \d+ replaced/ })).toContainText(before ? "0 days added, 1 replaced" : "1 day added, 0 replaced");
  const now = pesos * 100 + 25;
  expect(await cost(USERS.admin)).toBe(now);
  expect(await cost(USERS.managerA), "the city's own manager is told the same cost").toBe(now);

  await page.getByRole("link", { name: "See the ad results" }).click();
  await page.getByRole("group", { name: "Show numbers for" }).getByRole("button", { name: "Dates" }).click();
  await page.getByLabel("First day").fill(IMPORT_DAY);
  await page.getByLabel("Last day").fill(IMPORT_DAY);
  await page.getByRole("button", { name: "Show these dates" }).click();
  await expect(main(page).getByRole("table", { name: "Ad results" }).getByRole("row", { name: new RegExp(campaign!.name) })).toContainText(whole(now));
  await page.context().close();
});

test("switching from the owner to a city manager shows none of the other cities' data (demo step 11)", async ({ browser }) => {
  const others = await ownerRows<{ id: string; name: string }>(`select id, name from cities where id <> $1::uuid`, CITY.santaAurelia);
  const theirAds = await ownerRows<{ name: string }>(`select name from campaigns where "cityId" is not null and "cityId" <> $1::uuid`, CITY.santaAurelia);
  const theirCrew = await ownerRows<{ name: string }>(
    `select u.name from users u where u.role in ('STAFF', 'SUBCONTRACTOR') and not exists (select 1 from user_cities c where c."userId" = u.id and c."cityId" = $1::uuid)`,
    CITY.santaAurelia,
  );
  const names = [...others, ...theirAds, ...theirCrew].map((r) => r.name);
  expect(names.length).toBeGreaterThan(5);
  const none = async (page: Page) => {
    const text = await main(page).innerText();
    for (const name of names) expect(text, `nothing of ${name}`).not.toContain(name);
  };

  // The owner looks at the whole company, then narrows to another city, and signs out from there.
  const page = await signedIn(browser, USERS.admin, `/dashboard?${custom(MAY)}`);
  const everyone = await report<Overview>(USERS.admin, "overview", MAY);
  await expect(tile(page, "Money earned")).toContainText(whole(everyone.current.revenueMinor));
  await page.getByRole("combobox", { name: "City" }).click();
  await page.getByRole("option", { name: others[0]!.name, exact: true }).click();
  await expect(page).toHaveURL(/city=/);
  await page.getByRole("button", { name: /Rommel Guevarra/ }).click();
  await page.getByText("Sign out").click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  const asked: string[] = [];
  page.on("request", (r) => r.url().startsWith(`${API_URL}/insights/`) && asked.push(r.url()));
  await submitSignIn(page, USERS.managerA);
  await expect(heading(page)).toHaveText(/, Gina$/);
  await expect(page).not.toHaveURL(/city=/);
  await idle(page);
  await expect(page.getByRole("combobox", { name: "City" })).toHaveCount(0);
  await none(page);
  expect(asked.filter((u) => others.some((c) => u.includes(c.id))), "no report is asked for another city").toEqual([]);

  await page.getByRole("group", { name: "Show numbers for" }).getByRole("button", { name: "Dates" }).click();
  await page.getByLabel("First day").fill(MAY.from);
  await page.getByLabel("Last day").fill(MAY.to);
  await page.getByRole("button", { name: "Show these dates" }).click();
  const own = await report<Overview>(USERS.managerA, "overview", MAY);
  expect(own.current.revenueMinor).toBeLessThan(everyone.current.revenueMinor);
  await expect(tile(page, "Money earned")).toContainText(whole(own.current.revenueMinor));
  await none(page);
  for (const name of ["Ads", "Jobs and crew", "Money owed"]) {
    await tab(page, name).click();
    await idle(page);
    await expect(heading(page)).toBeVisible();
    await none(page);
  }
  await page.context().close();
});

test("another city's filter gives a manager nothing; import and export are the owner's; crew get 403 everywhere", async () => {
  const empty = await report<Overview>(USERS.managerA, "overview", { ...MAY, cityId: CITY.portMarisol });
  expect(empty.current).toMatchObject({ revenueMinor: 0, jobsCompleted: 0, leads: 0, booked: 0 });
  expect(empty.byCity).toEqual([]);
  expect((await report<Campaigns>(USERS.managerA, "campaigns", { ...MAY, cityId: CITY.portMarisol })).rows).toEqual([]);
  expect((await report<Operations>(USERS.managerA, "operations", { ...MAY, cityId: CITY.portMarisol })).crew).toEqual([]);
  expect((await report<Money>(USERS.managerA, "money", { cityId: CITY.portMarisol })).outstandingMinor).toBe(0);

  const row = { rows: [{ campaign: "google-brand", day: IMPORT_DAY, amountMinor: 1 }] };
  const tryAll = async (email: string, expected: number, paths: string[]) => {
    const headers = bearer(await apiToken(api, email));
    for (const path of paths) expect((await api.get(`${API_URL}/insights/${path}`, { headers })).status(), `${email} ${path}`).toBe(expected);
    expect((await api.post(`${API_URL}/insights/ad-spend/import`, { headers, data: row })).status(), `${email} import`).toBe(403);
  };
  const conversions = `conversions?${query({ ...MAY, platform: "GOOGLE_ADS" })}`;
  await tryAll(USERS.managerA, 403, [conversions]);
  const all = [`overview?${query(MAY)}`, `campaigns?${query(MAY)}`, `operations?${query(MAY)}`, "money", conversions];
  await tryAll(STAFF_A["Bea Guevarra"]!, 403, all);
  await tryAll(USERS.subcontractor, 403, all);
  expect((await api.get(`${API_URL}/insights/money`)).status(), "signed out").toBe(401);
});

test("the conversion export holds the click, the time, the value and the job, and no customer detail", async ({ browser }) => {
  const page = await signedIn(browser, USERS.admin, `/dashboard/ads?${custom(MAY)}`);
  const secrets = await ownerRows<{ s: string }>(`select s from (select name as s from customers union select phone from customers union select email from customers union select name from leads union select phone from leads) x where s is not null and s <> ''`);
  expect(secrets.length).toBeGreaterThan(20);
  for (const platform of ["GOOGLE_ADS", "META_ADS"] as const) {
    const column = platform === "GOOGLE_ADS" ? "gclid" : "fbclid";
    // By hand: paid jobs finished in May whose own inquiry carries this platform's click id.
    const expected = await ownerRows<{ click: string; reference: string }>(
      `select l.${column} as click, j.reference from jobs j join bookings b on b.id = j."bookingId" join quotes q on q.id = b."quoteId" join leads l on l.id = q."leadId"
       where j."deletedAt" is null and j.status = 'PAID' and l.${column} <> '' and ${between('j."completedAt"')}`,
      MAY.from,
      MAY.to,
    );
    expect(expected.length, platform).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Send results to ad platforms" }).click();
    const dialog = page.getByRole("dialog");
    if (platform === "META_ADS") {
      await dialog.getByRole("combobox", { name: "Where the file is going" }).click();
      await page.getByRole("option", { name: "Facebook and Instagram (Meta)" }).click();
    }
    const [file] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download the file" }).click()]);
    const stream = await file.createReadStream();
    let text = "";
    for await (const chunk of stream) text += String(chunk);
    expect(text.trim().split("\r\n")).toHaveLength(expected.length + 1);
    for (const row of expected) {
      expect(text).toContain(row.click);
      if (platform === "META_ADS") expect(text).toContain(row.reference);
    }
    for (const { s } of secrets) expect(text, "no customer detail in the file").not.toContain(s);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  await page.context().close();
});

// DEFECT (frontend, Low): a long campaign name with no spaces is not wrapped in the ad report. At 360 px the page scrolls sideways;
// in the wide table the name is drawn over the cost and the return. Remove `test.fail` once the name cell breaks the word.
test.fail("a long campaign name with no spaces does not push the ad report sideways on a phone", async ({ browser }) => {
  const [campaign] = await ownerRows<{ id: string; name: string }>(`select id, name from campaigns where "utmCampaign" = 'google-brand'`);
  const rename = (name: string) => ownerRows(`update campaigns set name = $1 where id = $2::uuid returning id`, name, campaign!.id);
  await rename(`Brand_search_${"x".repeat(100)}`);
  try {
    const context = await newContext(browser, { viewport: { width: 360, height: 800 } });
    const page = await context.newPage();
    await signIn(page, USERS.admin, `/dashboard/ads?${custom(MAY)}`);
    await expect(main(page).getByRole("list", { name: "Ad results" })).toContainText("Brand_search_");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await context.close();
  } finally {
    await rename(campaign!.name);
  }
});
