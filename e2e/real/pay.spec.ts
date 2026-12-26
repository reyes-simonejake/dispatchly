/**
 * Phase 4c pay screens against the REAL API (docs/PAYROLL.md): what is on screen equals what the API answers, the writes go through the browser
 * across origins (Idempotency-Key, DELETE, PUT), and roles and city scope hold. Skipped when the API has no pay routes yet (before PR #126).
 *
 * The seed leaves a draft run for May 16 to 31 in every city; this file approves Santa Aurelia's, so it needs a freshly seeded database.
 * One sign-in per person (the sign-in limit is per account); later screens are reached by client-side navigation, which keeps the session.
 */
import { randomInt, randomUUID } from "node:crypto";
import { type APIRequestContext, type BrowserContext, expect, type Locator, type Page, request as playwrightRequest, test } from "@playwright/test";
import { chooseCommissionRule, type CommissionRule, commissionForJobMinor, payPeriodFor } from "../../packages/shared/src/payroll.js";
import { body, bookJob, type Caller, finishJob, firstCustomerId, freeWorkingStart, signInAs } from "../fixtures/jobs";
import { moneyPost } from "../fixtures/payments-real";
import { API_URL, CITY, newContext, signIn, STAFF_A, USERS } from "../fixtures/real";

test.describe.configure({ mode: "serial" });

const CLEANER = "Liza Manalastas";
const PARTNER = "Dindo Bautista";
const MANAGER = "Gina Fajardo";
const MAY = "2026-05-16";

interface Summary { id: string; userId: string; userName: string; role: string; status: string; netMinor: number; payoutMinor: number; canAct: boolean }
interface Run { id: string; cityId: string; periodStart: string; status: string; payoutMinor: number; statements: Summary[]; warnings: { kind: string; jobId: string; jobReference: string }[] }
interface Line { id: string; kind: string; amountMinor: number; jobId: string | null; jobReference: string | null }
interface Statement extends Summary { lines: Line[] }
interface Mine { id: string; status: string; periodStart: string; netMinor: number; payoutMinor: number; lines: Record<string, unknown>[] }

const peso = (minor: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(minor / 100);
const signed = (minor: number) => (minor < 0 ? `−${peso(-minor)}` : peso(minor));

let api: APIRequestContext;
let admin: Caller;
let manager: Caller;
let managerB: Caller;
let cleaner: Caller;
let partner: Caller;
const contexts: BrowserContext[] = [];
let adminPage: Page;
let managerPage: Page;
let mayRunId = "";

const get = async <T>(who: Caller, path: string): Promise<T> => {
  const r = await who.get(path);
  expect(r.status(), `GET ${path}: ${await body(r)}`).toBe(200);
  return (await r.json()) as T;
};
const runOf = (who: Caller, id: string) => get<Run>(who, `/pay-runs/${id}`);
const statementOf = async (name: string) => {
  const found = (await runOf(admin, mayRunId)).statements.find((s) => s.userName === name);
  expect(found, `a May statement for ${name}`).toBeTruthy();
  return get<Statement>(admin, `/pay-statements/${found!.id}`);
};

/** A full load would drop the in-memory session, so move the way a link does. */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

async function signedIn(browser: import("@playwright/test").Browser, email: string, path: string) {
  const context = await newContext(browser, { timezoneId: "Asia/Manila", locale: "en-PH" });
  contexts.push(context);
  await context.addInitScript(() => localStorage.setItem("dispatchly.tour-done", "1"));
  const page = await context.newPage();
  await signIn(page, email, path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return page;
}

const slip = (page: Page) => page.getByRole("main").getByRole("article", { name: /^Pay slip:/ });
const actions = (page: Page) => page.getByRole("complementary", { name: "What to do" });
const confirm = (page: Page, name: string, button: string) => page.getByRole("dialog", { name }).getByRole("button", { name: button, exact: true }).click();

async function openStatement(page: Page, s: Summary) {
  await go(page, `/pay/statements/${s.id}`);
  await expect(page.getByRole("heading", { level: 1, name: `${s.userName}’s pay` })).toBeVisible();
}

/** The slip shows exactly the API's lines, in the API's order, and its total. */
async function slipMatches(page: Page, lines: { amountMinor: number }[], payoutMinor: number) {
  const rows = slip(page).getByRole("list", { name: "Lines" }).getByRole("listitem");
  await expect(rows).toHaveCount(lines.length);
  for (const [i, line] of lines.entries()) await expect(rows.nth(i)).toContainText(signed(line.amountMinor));
  await expect(slip(page)).toContainText(peso(payoutMinor));
}

async function approveOnScreen(page: Page, s: Summary) {
  await actions(page).getByRole("button", { name: `Approve ${peso(s.payoutMinor)}` }).click();
  await confirm(page, `Approve pay for ${s.userName}?`, "Approve");
  await expect(page.getByText(`Approved ${peso(s.payoutMinor)} for ${s.userName}`)).toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  // Without a token a route that exists answers 401; one that does not answers 404.
  const probe = await api.get(`${API_URL}/pay-runs`);
  test.skip(probe.status() === 404, "this API has no /pay-runs route yet (the Phase 4c API, PR #126, is not on this checkout)");
  expect(probe.status()).toBe(401);

  admin = await signInAs(api, USERS.admin);
  manager = await signInAs(api, USERS.managerA);
  managerB = await signInAs(api, USERS.managerB);
  cleaner = await signInAs(api, STAFF_A[CLEANER]!);
  partner = await signInAs(api, USERS.subcontractor);

  const drafts = await get<{ items: Run[] }>(admin, `/pay-runs?cityId=${CITY.santaAurelia}&status=DRAFT`);
  const may = drafts.items.find((r) => r.periodStart === MAY);
  expect(may, "Santa Aurelia's seeded May 16 to 31 draft is still open: seed the database again before running this file").toBeTruthy();
  mayRunId = may!.id;

  adminPage = await signedIn(browser, USERS.admin, "/pay");
  managerPage = await signedIn(browser, USERS.managerA, "/pay");
});

test.afterAll(async () => {
  for (const context of contexts) await context.close();
  await api?.dispose();
});

test("the list, the run and every statement show the API's figures to the centavo", async () => {
  const page = adminPage;
  const run = await runOf(admin, mayRunId);
  const row = page.getByRole("list", { name: "Pay run list" }).getByRole("link", { name: /May 16–31, 2026.*Santa Aurelia/ });
  await expect(row).toContainText(peso(run.payoutMinor));
  await row.click();
  await expect(page.getByRole("region", { name: "Totals" })).toContainText(peso(run.payoutMinor));
  const rows = page.getByRole("list", { name: "Pay statements" }).getByRole("link");
  await expect(rows).toHaveCount(run.statements.length);
  for (const s of run.statements) await expect(rows.filter({ hasText: s.userName })).toContainText(peso(s.payoutMinor));
  for (const s of run.statements) {
    const detail = await get<Statement>(admin, `/pay-statements/${s.id}`);
    expect(detail.netMinor).toBe(detail.lines.reduce((t, l) => t + l.amountMinor, 0));
    await openStatement(page, s);
    await slipMatches(page, detail.lines, s.payoutMinor);
  }
});

test("a manager cannot act on their own pay, on screen or over HTTP", async () => {
  const own = await statementOf(MANAGER);
  await openStatement(managerPage, own);
  await expect(actions(managerPage)).toContainText("This is your own pay");
  await expect(actions(managerPage).getByRole("button")).toHaveCount(0);
  await expect(slip(managerPage)).not.toContainText("commission on");
  const base = `/pay-statements/${own.id}`;
  for (const r of [
    await manager.post(`${base}/approve`, { expectedNetMinor: own.netMinor }),
    await manager.post(`${base}/mark-paid`),
    await moneyPost(api, manager, `${base}/adjustments`, { amountMinor: 100, reason: "For me" }),
  ]) {
    expect(r.status()).toBe(403);
    expect((await r.json()).code).toBe("pay_statement_own");
  }
});

test("another city's manager sees none of it, and crew have no way in", async ({ browser }) => {
  const one = (await runOf(admin, mayRunId)).statements[0]!;
  expect((await managerB.get(`/pay-runs/${mayRunId}`)).status()).toBe(404);
  expect((await managerB.get(`/pay-statements/${one.id}`)).status()).toBe(404);
  expect((await managerB.post(`/pay-statements/${one.id}/approve`, { expectedNetMinor: one.netMinor })).status()).toBe(404);
  for (const who of [cleaner, partner]) for (const path of ["/pay-runs", `/pay-runs/${mayRunId}`, `/pay-statements/${one.id}`, "/commission-rules"]) expect((await who.get(path)).status(), path).toBe(403);
  expect((await admin.get("/me/pay-statements")).status()).toBe(403);

  const page = await signedIn(browser, USERS.managerB, "/pay");
  const list = page.getByRole("list", { name: "Pay run list" }).getByRole("link");
  await expect(list.first()).toBeVisible();
  for (const row of await list.all()) await expect(row).toContainText("Port Marisol");
  await go(page, `/pay/statements/${one.id}`);
  await expect(page.getByRole("main")).toContainText("This pay statement is no longer there");
  await expect(page.getByRole("main")).not.toContainText(one.userName);
});

test("add and remove an adjustment, meet a changed total, approve and mark paid", async () => {
  const page = managerPage;
  const start = await statementOf(CLEANER);
  await openStatement(page, start);
  const add = async () => {
    await actions(page).getByRole("button", { name: "Add an adjustment" }).click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Amount (₱)").fill("1,000.25");
    await form.getByLabel("What is it for?").fill("Qa adjustment");
    await form.getByRole("button", { name: "Save adjustment" }).click();
    await expect(form).toBeHidden();
  };
  await add();
  const added = await statementOf(CLEANER);
  expect(added.netMinor).toBe(start.netMinor + 100_025);
  await slipMatches(page, added.lines, added.payoutMinor);

  await slip(page).getByRole("button", { name: `Remove adjustment of ${peso(100_025)}` }).click();
  await confirm(page, "Remove this adjustment?", "Remove it");
  await expect(page.getByText("Adjustment removed")).toBeVisible();
  expect((await statementOf(CLEANER)).netMinor).toBe(start.netMinor);
  await slipMatches(page, start.lines, start.payoutMinor);

  // The owner adds ₱123.45 while the manager is being asked to confirm.
  await actions(page).getByRole("button", { name: `Approve ${peso(start.payoutMinor)}` }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const meanwhile = await moneyPost(api, admin, `/pay-statements/${start.id}/adjustments`, { amountMinor: 12_345, reason: "Added meanwhile" });
  expect(meanwhile.status(), await body(meanwhile)).toBe(201);
  await confirm(page, `Approve pay for ${CLEANER}?`, "Approve");
  await expect(page.getByRole("alert")).toContainText(`it was ${peso(start.netMinor)} and is now ${peso(start.netMinor + 12_345)}`);
  const now = await statementOf(CLEANER);
  expect([now.status, now.netMinor]).toEqual(["DRAFT", start.netMinor + 12_345]);
  await slipMatches(page, now.lines, now.payoutMinor);

  await approveOnScreen(page, now);
  await actions(page).getByRole("button", { name: "Mark as paid" }).click();
  await confirm(page, `Mark ${CLEANER} as paid?`, "Yes, I paid it");
  await expect(page.getByText(`Recorded as paid to ${CLEANER}`)).toBeVisible();
  const paid = await statementOf(CLEANER);
  expect([paid.status, paid.payoutMinor]).toEqual(["PAID", now.payoutMinor]);
});

test("a partner team's missing amount: set from the run, changed and cleared on the job, then approved and locked", async () => {
  const page = managerPage;
  const before = await runOf(admin, mayRunId);
  const missing = before.warnings.find((w) => w.kind === "PAYOUT_AMOUNT_MISSING")!;
  expect(missing, "the seed leaves one partner job without an amount").toBeTruthy();
  const was = before.statements.find((s) => s.userName === PARTNER)!;

  await go(page, `/pay/runs/${mayRunId}`);
  await page.getByRole("button", { name: `Set the amount for ${PARTNER} on ${missing.jobReference}` }).click();
  const form = page.getByRole("dialog", { name: `Amount for ${missing.jobReference}` });
  await form.getByLabel("Agreed amount (₱)").fill("2,345.67");
  await form.getByRole("button", { name: "Save amount" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText("Blocks approval")).toHaveCount(0);
  const set = await statementOf(PARTNER);
  expect(set.payoutMinor).toBe(was.payoutMinor + 234_567);
  await expect(page.getByRole("list", { name: "Pay statements" }).getByRole("link", { name: new RegExp(PARTNER) })).toContainText(peso(set.payoutMinor));

  await go(page, `/jobs?open=${missing.jobId}`);
  const sheet = page.getByRole("dialog").first();
  await expect(sheet).toContainText(`${peso(234_567)} agreed`);
  await sheet.getByRole("button", { name: `Change the amount for ${PARTNER}` }).click();
  await form.getByRole("button", { name: "Use standard rate" }).click();
  await expect(sheet).toContainText("Standard rate per job");
  expect((await statementOf(PARTNER)).payoutMinor, "they have no standard rate, so it is missing again").toBe(was.payoutMinor);
  await sheet.getByRole("button", { name: `Change the amount for ${PARTNER}` }).click();
  await form.getByLabel("Agreed amount (₱)").fill("2000");
  await form.getByRole("button", { name: "Save amount" }).click();
  await expect(sheet).toContainText(`${peso(200_000)} agreed`);

  const draft = await statementOf(PARTNER);
  expect(draft.payoutMinor).toBe(was.payoutMinor + 200_000);
  await openStatement(page, draft);
  await slipMatches(page, draft.lines, draft.payoutMinor);
  await approveOnScreen(page, draft);
  await go(page, `/jobs?open=${missing.jobId}`);
  await expect(sheet).toContainText("On approved pay, so it can’t change");
  await expect(sheet.getByRole("button", { name: `Change the amount for ${PARTNER}` })).toHaveCount(0);
});

for (const [role, email, who] of [
  ["a cleaner", STAFF_A[CLEANER]!, () => cleaner],
  ["a partner team", USERS.subcontractor, () => partner],
  ["a city manager", USERS.managerA, () => manager],
] as const) {
  test(`My pay for ${role} shows the API's approved statements and nothing about rates or prices`, async ({ browser }) => {
    const mine = await get<Mine[]>(who(), "/me/pay-statements?pageSize=12");
    expect(mine.length).toBeGreaterThan(0);
    const raw = JSON.stringify(mine);
    expect(raw).not.toMatch(/basis|rateBps|baseMinor|sharedBy|price|jobId|userId/i);
    expect(mine.some((s) => s.status === "DRAFT")).toBe(false);

    const page = await signedIn(browser, email, "/my-pay");
    const periods = page.getByRole("list", { name: "Pay periods" }).getByRole("button");
    await expect(periods).toHaveCount(mine.length);
    for (const [i, s] of mine.entries()) {
      await periods.nth(i).click();
      await slipMatches(page, s.lines as unknown as { amountMinor: number }[], s.payoutMinor);
      await expect(page.getByRole("main")).not.toContainText(/%|commission on|split \d|VAT/);
    }
  });
}

/** Demo step 8: a finished job's invoice is paid, and its commission is on the next run, linked to the job. */
test("job done and invoice paid: the commission is on the next run, to the centavo, and links to the job", async () => {
  // Only one draft per city: approve what is left of May.
  for (const s of (await runOf(admin, mayRunId)).statements.filter((s) => s.status === "DRAFT")) {
    const r = await admin.post(`/pay-statements/${s.id}/approve`, { expectedNetMinor: s.netMinor });
    expect(r.status(), await body(r)).toBe(200);
  }
  // A cleaner who does Deep Clean in Santa Aurelia (the service the job fixture books).
  const crew = await signInAs(api, STAFF_A["Bea Guevarra"]!);
  const startsAt = await freeWorkingStart(crew.userId, 40, 340);
  const booked = await bookJob(api, manager, await firstCustomerId(manager), crew.userId, startsAt, `${randomInt(100, 999)} Qa Payroll Road ${randomUUID().slice(0, 6)}`);
  await finishJob(crew, booked.jobId);
  const made = await manager.post("/invoices", { jobId: booked.jobId });
  expect(made.status(), await body(made)).toBe(201);
  const sent = await manager.post(`/invoices/${(await made.json()).id}/send`);
  expect(sent.status(), await body(sent)).toBe(200);
  const invoice = (await sent.json()) as { id: string; totalMinor: number; subtotalMinor: number; discountMinor: number };
  const cash = await moneyPost(api, admin, `/invoices/${invoice.id}/payments`, { method: "CASH", amountMinor: invoice.totalMinor, receivedAt: new Date(Date.now() - 1000).toISOString() });
  expect(cash.status(), await body(cash)).toBe(201);

  const job = await get<{ reference: string; serviceId: string }>(manager, `/jobs/${booked.jobId}`);
  const rules = await get<CommissionRule[]>(admin, "/commission-rules");
  const rule = chooseCommissionRule(rules, { serviceId: job.serviceId, role: "STAFF", completedAt: new Date().toISOString() })!;
  const expected = commissionForJobMinor(rule.kind === "PERCENT" ? { kind: "PERCENT", rateBps: rule.rateBps! } : rule.kind === "FLAT" ? { kind: "FLAT", flatMinor: rule.flatMinor! } : { kind: "TIERED", tiers: rule.tiers! }, invoice.subtotalMinor - invoice.discountMinor);

  const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const period = payPeriodFor(today);
  const page = adminPage;
  await go(page, "/pay");
  const choose = async (field: Locator, option: string | RegExp) => {
    await field.click();
    await page.getByRole("option", { name: option }).click();
  };
  await choose(page.getByRole("combobox", { name: "City" }), "Santa Aurelia");
  await choose(page.getByRole("combobox", { name: "Period" }), `${new Intl.DateTimeFormat("en-PH", { month: "long", timeZone: "UTC" }).format(new Date(period.periodStart))} ${Number(period.periodStart.slice(8))}–${Number(period.periodEnd.slice(8))}, ${today.slice(0, 4)}`);
  await page.getByRole("button", { name: "Work it out" }).first().click();
  await expect(page).toHaveURL(/\/pay\/runs\/[0-9a-f-]+$/);
  const run = await runOf(admin, page.url().split("/").pop()!);
  expect(run.periodStart).toBe(period.periodStart);
  await expect(page.getByRole("region", { name: "Totals" })).toContainText(peso(run.payoutMinor));

  const mine = run.statements.find((s) => s.userId === crew.userId)!;
  const detail = await get<Statement>(admin, `/pay-statements/${mine.id}`);
  expect(detail.lines.find((l) => l.jobId === booked.jobId)).toMatchObject({ kind: "COMMISSION", jobReference: job.reference, amountMinor: expected });
  await openStatement(page, mine);
  await slipMatches(page, detail.lines, mine.payoutMinor);
  await expect(actions(page).getByRole("button", { name: /^Approve / })).toBeDisabled();
  await slip(page).getByRole("link", { name: job.reference }).click();
  await expect(page.getByRole("dialog")).toContainText(job.reference);
});

test("the owner adds a tiered rule and ends it; a manager only reads", async () => {
  const page = adminPage;
  await go(page, "/pay/rules");
  await page.getByRole("button", { name: "New rule" }).click();
  const sheet = page.getByRole("dialog", { name: "New commission rule" });
  await sheet.getByRole("combobox", { name: "Which cleaning" }).click();
  await page.getByRole("option", { name: "Window Clean" }).click();
  await sheet.getByRole("radio", { name: "Steps" }).click();
  await sheet.getByLabel("Up to (₱)").first().fill("1000");
  await sheet.getByLabel("Percent", { exact: true }).nth(0).fill("5");
  await sheet.getByLabel("Percent", { exact: true }).nth(1).fill("9");
  // Far in the future, so it changes nobody's pay.
  await sheet.getByLabel("Starts on").fill("2030-01-01");
  await sheet.getByRole("button", { name: "Add rule" }).click();
  await expect(sheet).toBeHidden();
  const find = async () => (await get<{ id: string; effectiveFrom: string; effectiveTo: string | null; tiers: unknown }[]>(admin, "/commission-rules")).find((r) => r.effectiveFrom === "2029-12-31T16:00:00.000Z")!;
  expect((await find()).tiers).toEqual([{ fromMinor: 0, toMinor: 100_000, rateBps: 500 }, { fromMinor: 100_000, toMinor: null, rateBps: 900 }]);

  await page.getByRole("button", { name: "Set the end of the rule for Cleaners, Window Clean" }).click();
  const end = page.getByRole("dialog", { name: "Stop this rule?" });
  await end.getByLabel("Stops from").fill("2030-02-01");
  await end.getByRole("button", { name: "Stop the rule" }).click();
  await expect(end).toBeHidden();
  await expect.poll(async () => (await find()).effectiveTo).toBe("2030-01-31T16:00:00.000Z");

  await go(managerPage, "/pay/rules");
  await expect(managerPage.getByRole("region", { name: "In force now" })).toBeVisible();
  await expect(managerPage.getByRole("button", { name: "New rule" })).toHaveCount(0);
  expect((await manager.post("/commission-rules", { serviceId: null, role: "STAFF", kind: "PERCENT", rateBps: 9000, effectiveFrom: "2031-01-01T00:00:00.000Z" })).status()).toBe(403);
});
