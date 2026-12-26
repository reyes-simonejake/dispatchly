/**
 * Phase 4c pay screens against the in-browser mock API (docs/PAYROLL.md): build, approve (also when the total moved), own pay,
 * adjustments, mark paid, rules, a partner team's amount, My pay without rates or prices, roles and city scope, axe and 360 px.
 * The clock is frozen at 2026-12-07, so the last ended half month is November 16 to 30 and Santa Aurelia's run for it is a draft.
 * The real-API twin is real/pay.spec.ts.
 */
import type { Locator, Page } from "@playwright/test";
import { scan, settled } from "../fixtures/axe";
import { call, peso } from "../fixtures/invoices-mock";
import { PERSONAS, type PersonaKey } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

/** A cold dev server can take longer than the default to show the first screen. */
const loaded = expect.configure({ timeout: 30_000 });

const AURELIA_DRAFT = /November 16–30, 2026.*Santa Aurelia/;

interface Summary { id: string; userName: string; netMinor: number; payoutMinor: number; status: string }
interface Run { id: string; cityId: string; periodStart: string; status: string; payoutMinor: number; statements: Summary[]; warnings: { kind: string; jobId: string; jobReference: string }[] }

async function runs(page: Page, persona: PersonaKey = "admin") {
  return (await call<{ items: Run[] }>(page, "GET", "/api/v1/pay-runs?pageSize=100", persona)).body.items;
}
async function runDetail(page: Page, id: string, persona: PersonaKey = "admin") {
  return (await call<Run>(page, "GET", `/api/v1/pay-runs/${id}`, persona)).body;
}

/** Santa Aurelia's draft run, its statements by name, as the API has them now. */
async function aureliaDraft(page: Page, persona: PersonaKey = "admin") {
  await page.goto("/pay");
  await loaded(page.getByRole("list", { name: "Pay run list" })).toBeVisible();
  const draft = (await runs(page, persona)).find((r) => r.status === "DRAFT" && r.periodStart === "2026-11-16");
  expect(draft, "the seed has a draft run for November 16 to 30").toBeTruthy();
  const detail = await runDetail(page, draft!.id, persona);
  const byName = (name: string) => {
    const found = detail.statements.find((s) => s.userName === name);
    expect(found, `a statement for ${name}`).toBeTruthy();
    return found!;
  };
  return { ...detail, byName };
}

async function openStatement(page: Page, id: string, name: string) {
  await page.goto(`/pay/statements/${id}`);
  await loaded(page.getByRole("heading", { level: 1, name: `${name}’s pay` })).toBeVisible();
}

const actions = (page: Page) => page.getByRole("complementary", { name: "What to do" });
const slip = (page: Page) => page.getByRole("main").getByRole("article", { name: /^Pay slip:/ });
const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });

/** Chooses an option of a select, retrying open-and-click: the list can re-render while it is opening. */
async function choose(page: Page, field: Locator, option: string) {
  await expect(async () => {
    await field.click();
    await page.getByRole("option", { name: option, exact: true }).click({ timeout: 2_000 });
    await expect(field).toContainText(option, { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

/** Acts as another demo person in the same browser, so the demo data made so far is kept. */
async function becomes(page: Page, persona: PersonaKey, path: string) {
  await page.evaluate((id) => localStorage.setItem("dispatchly.persona", id), PERSONAS[persona].id);
  await page.goto(path);
}

test.describe("building a pay run", () => {
  test("the owner works out a city's run: the total is the sum of the statements, and working it out again changes nothing", async ({ page }) => {
    await page.goto("/pay");
    await choose(page, page.getByRole("combobox", { name: "City" }), "Tanaw Bay");
    await choose(page, page.getByRole("combobox", { name: "Period" }), "November 16–30, 2026");
    await page.getByRole("button", { name: "Work it out" }).click();
    await expect(page).toHaveURL(/\/pay\/runs\/[^/]+$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tanaw Bay, November 16–30, 2026");

    const id = page.url().split("/").pop()!;
    const first = await runDetail(page, id);
    expect(first.statements.length).toBeGreaterThan(0);
    expect(first.payoutMinor).toBe(first.statements.reduce((t, s) => t + s.payoutMinor, 0));
    await expect(page.getByRole("region", { name: "Totals" })).toContainText(peso(first.payoutMinor));
    for (const s of first.statements) {
      await expect(page.getByRole("list", { name: "Pay statements" }).getByRole("link", { name: new RegExp(s.userName) })).toContainText(peso(s.payoutMinor));
    }

    await page.getByRole("button", { name: "Recalculate" }).click();
    await expect(page.getByRole("button", { name: "Recalculate" })).toBeEnabled();
    const again = await runDetail(page, id);
    expect(again.statements.map((s) => [s.userName, s.netMinor])).toEqual(first.statements.map((s) => [s.userName, s.netMinor]));
    await page.goto("/pay");
    expect((await runs(page)).filter((r) => r.periodStart === "2026-11-16" && r.cityId === first.cityId), "one run per city and period").toHaveLength(1);
  });

  test("a period that is still running can be looked at but not approved", async ({ page }) => {
    await page.goto("/pay");
    await choose(page, page.getByRole("combobox", { name: "City" }), "Port Marisol");
    await choose(page, page.getByRole("combobox", { name: "Period" }), "December 1–15, 2026");
    await expect(page.getByText(/Still running\. You can look now and approve from December 16, 2026/)).toBeVisible();
    await page.getByRole("button", { name: "Work it out" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Port Marisol, December 1–15, 2026");
    const run = await runDetail(page, page.url().split("/").pop()!);
    expect(run.statements.length, "the demo has finished, paid jobs early in December").toBeGreaterThan(0);
    const statement = run.statements[0]!;
    await openStatement(page, statement.id, statement.userName);
    await expect(actions(page).getByRole("button", { name: /^Approve / })).toBeDisabled();
    await expect(actions(page)).toContainText("This period is still running");
    const forced = await call<{ code: string }>(page, "POST", `/api/v1/pay-statements/${statement.id}/approve`, "admin", { expectedNetMinor: statement.netMinor });
    expect([forced.status, forced.body.code]).toEqual([422, "pay_period_invalid"]);
  });

  test.describe("as a city manager", () => {
    test.use({ persona: "aurelia" });

    test("there is no city to choose, and a second draft for the city is refused with a link to the first", async ({ page }) => {
      await page.goto("/pay");
      await expect(page.getByRole("button", { name: "Work it out" })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "City" })).toHaveCount(0);
      await choose(page, page.getByRole("combobox", { name: "Period" }), "December 1–15, 2026");
      await page.getByRole("button", { name: "Work it out" }).click();
      await expect(page.getByRole("alert")).toContainText("already has a draft pay run");
      await page.getByRole("link", { name: "Open that draft" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Santa Aurelia, November 16–30, 2026");
    });
  });
});

test.describe("approving and paying", () => {
  test.use({ persona: "aurelia" });

  test("approve, then mark paid, then the cleaner sees it in My pay", async ({ page }) => {
    const run = await aureliaDraft(page, "aurelia");
    const bea = run.byName("Bea Santillan");
    await page.getByRole("list", { name: "Pay run list" }).getByRole("link", { name: AURELIA_DRAFT }).click();
    await page.getByRole("list", { name: "Pay statements" }).getByRole("link", { name: /Bea Santillan/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Bea Santillan’s pay" })).toBeVisible();

    await actions(page).getByRole("button", { name: `Approve ${peso(bea.payoutMinor)}` }).click();
    const confirm = dialog(page, "Approve pay for Bea Santillan?");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(actions(page).getByRole("button", { name: `Approve ${peso(bea.payoutMinor)}` })).toBeVisible();

    await actions(page).getByRole("button", { name: `Approve ${peso(bea.payoutMinor)}` }).click();
    await confirm.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(`Approved ${peso(bea.payoutMinor)} for Bea Santillan`)).toBeVisible();
    await expect(actions(page)).toContainText("Lines can’t change now");
    await expect(actions(page).getByRole("button", { name: "Add an adjustment" })).toHaveCount(0);
    await expect(slip(page).getByRole("button", { name: /^Remove adjustment/ })).toHaveCount(0);
    await expect(slip(page)).toContainText(/PS-\d{6}/);

    await actions(page).getByRole("button", { name: "Mark as paid" }).click();
    const paid = dialog(page, "Mark Bea Santillan as paid?");
    await expect(paid).toContainText(peso(bea.payoutMinor));
    await paid.getByRole("button", { name: "Yes, I paid it" }).click();
    await expect(page.getByText("Recorded as paid to Bea Santillan")).toBeVisible();
    await expect(actions(page)).toContainText(/^Paid .*Approved by Liza Mendoza/);
    await expect(actions(page).getByRole("button", { name: "Mark as paid" })).toHaveCount(0);

    await becomes(page, "staff", "/my-pay");
    const newest = page.getByRole("list", { name: "Pay periods" }).getByRole("button").first();
    await expect(newest).toContainText("November 16–30, 2026");
    await expect(newest).toContainText(peso(bea.payoutMinor));
    await expect(newest).toContainText(/Paid /);
  });

  test("a total that changed while the approver was looking is refused, shows both figures, and can then be approved", async ({ page }) => {
    const run = await aureliaDraft(page, "aurelia");
    const aira = run.byName("Aira Panganiban");
    await openStatement(page, aira.id, aira.userName);
    await actions(page).getByRole("button", { name: `Approve ${peso(aira.payoutMinor)}` }).click();
    const confirm = dialog(page, "Approve pay for Aira Panganiban?");
    await expect(confirm).toBeVisible();

    // Someone else adds ₱100.00 while the question is on screen.
    const status = await page.evaluate(async ([id, persona]) => {
      const res = await fetch(`/api/v1/pay-statements/${id}/adjustments`, {
        method: "POST",
        headers: { "x-demo-persona": persona!, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ amountMinor: 10_000, reason: "Added by the owner meanwhile" }),
      });
      return res.status;
    }, [aira.id, PERSONAS.admin.id] as const);
    expect(status).toBe(201);

    await confirm.getByRole("button", { name: "Approve", exact: true }).click();
    const now = aira.netMinor + 10_000;
    await expect(page.getByRole("alert")).toContainText(`it was ${peso(aira.netMinor)} and is now ${peso(now)}`);
    await expect(slip(page)).toContainText("Added by the owner meanwhile");
    await actions(page).getByRole("button", { name: `Approve ${peso(now)}` }).click();
    await confirm.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(`Approved ${peso(now)} for Aira Panganiban`)).toBeVisible();
  });

  test("own pay has no approve, adjust or pay button, and the demo API refuses all three", async ({ page }) => {
    const run = await aureliaDraft(page, "aurelia");
    const own = run.byName("Liza Mendoza");
    await openStatement(page, own.id, own.userName);
    await expect(actions(page)).toContainText("This is your own pay. Someone else has to approve it.");
    await expect(actions(page).getByRole("button")).toHaveCount(0);
    await expect(slip(page), "a manager never sees the basis of their own commission").not.toContainText("commission on");

    const base = `/api/v1/pay-statements/${own.id}`;
    const approve = await call<{ code: string }>(page, "POST", `${base}/approve`, "aurelia", { expectedNetMinor: own.netMinor });
    const paid = await call<{ code: string }>(page, "POST", `${base}/mark-paid`, "aurelia", {});
    const adjust = await page.evaluate(async ([url, persona]) => {
      const res = await fetch(url!, { method: "POST", headers: { "x-demo-persona": persona!, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ amountMinor: 100_000, reason: "for me" }) });
      return res.status;
    }, [`${base}/adjustments`, PERSONAS.aurelia.id] as const);
    expect([approve.status, approve.body.code]).toEqual([403, "pay_statement_own"]);
    expect([paid.status, paid.body.code]).toEqual([403, "pay_statement_own"]);
    expect(adjust).toBe(403);

    // The owner can.
    await becomes(page, "admin", `/pay/statements/${own.id}`);
    await expect(actions(page).getByRole("button", { name: `Approve ${peso(own.payoutMinor)}` })).toBeEnabled();
  });

  test("another city's run and statement cannot be opened, and only this city is listed", async ({ page }) => {
    await page.goto("/pay");
    const list = page.getByRole("list", { name: "Pay run list" });
    await expect(list.getByRole("link").first()).toBeVisible();
    for (const row of await list.getByRole("link").all()) await expect(row).toContainText("Santa Aurelia");
    const marisol = (await runs(page, "admin")).find((r) => r.status === "APPROVED")!;
    const theirs = (await runDetail(page, marisol.id)).statements[0]!;

    expect((await call(page, "GET", `/api/v1/pay-runs/${marisol.id}`, "aurelia")).status).toBe(404);
    expect((await call(page, "GET", `/api/v1/pay-statements/${theirs.id}`, "aurelia")).status).toBe(404);
    await page.goto(`/pay/statements/${theirs.id}`);
    await expect(page.getByRole("main")).toContainText("This pay statement is no longer there");
    await expect(page.getByRole("main")).not.toContainText(theirs.userName);
    await page.goto(`/pay/runs/${marisol.id}`);
    await expect(page.getByRole("heading", { level: 1, name: "Pay run" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Pay statements" })).toHaveCount(0);
  });
});

test.describe("adjustments", () => {
  test("add one from the dialog, then remove it: the total moves and comes back", async ({ page }) => {
    const run = await aureliaDraft(page);
    const aira = run.byName("Aira Panganiban");
    await openStatement(page, aira.id, aira.userName);
    const open = () => actions(page).getByRole("button", { name: "Add an adjustment" }).click();
    const form = dialog(page, "Adjust Aira Panganiban’s pay");

    await open();
    await form.getByRole("button", { name: "Save adjustment" }).click();
    await expect(form).toContainText("Enter an amount above zero.");
    await form.getByLabel("Amount (₱)").fill("10,00");
    await form.getByRole("button", { name: "Save adjustment" }).click();
    await expect(form).toContainText("Check the commas");

    await form.getByRole("radio", { name: "Take off pay" }).click();
    await form.getByLabel("Amount (₱)").fill("100.55");
    await form.getByLabel("What is it for?").fill("Advance already handed over");
    await form.getByRole("button", { name: "Save adjustment" }).click();
    await expect(form).toBeHidden();
    await expect(page.getByText("Adjustment added")).toBeVisible();
    await expect(slip(page)).toContainText("Advance already handed over");
    await expect(actions(page).getByRole("button", { name: `Approve ${peso(aira.payoutMinor - 10_055)}` })).toBeVisible();

    await slip(page).getByRole("button", { name: `Remove adjustment of −${peso(10_055)}` }).click();
    await dialog(page, "Remove this adjustment?").getByRole("button", { name: "Remove it" }).click();
    await expect(page.getByText("Adjustment removed")).toBeVisible();
    await expect(slip(page)).not.toContainText("Advance already handed over");
    await expect(actions(page).getByRole("button", { name: `Approve ${peso(aira.payoutMinor)}` })).toBeVisible();
  });

  test("a deduction larger than the earnings pays nothing and says what is carried", async ({ page }) => {
    const run = await aureliaDraft(page);
    const aira = run.byName("Aira Panganiban");
    await openStatement(page, aira.id, aira.userName);
    await actions(page).getByRole("button", { name: "Add an adjustment" }).click();
    const form = dialog(page, "Adjust Aira Panganiban’s pay");
    await form.getByRole("radio", { name: "Take off pay" }).click();
    await form.getByLabel("Amount (₱)").fill("5000");
    await form.getByLabel("What is it for?").fill("Advance");
    await form.getByRole("button", { name: "Save adjustment" }).click();
    await expect(slip(page)).toContainText(`${peso(500_000 - aira.netMinor)} comes off the next pay`);
    await expect(actions(page).getByRole("button", { name: `Approve ${peso(0)}` })).toBeVisible();
  });
});

test.describe("a partner team's amount", () => {
  test("a missing amount blocks approval until it is set from the run; once approved it is locked on the job", async ({ page }) => {
    const run = await aureliaDraft(page);
    const sub = run.byName("Silangan Crew");
    const missing = run.warnings.find((w) => w.kind === "PAYOUT_AMOUNT_MISSING")!;
    await openStatement(page, sub.id, sub.userName);
    await expect(actions(page).getByRole("button", { name: /^Approve / })).toBeDisabled();
    await expect(actions(page)).toContainText("One job has no agreed amount");

    await actions(page).getByRole("link", { name: "Set it on the pay run" }).click();
    await expect(page.getByText("Blocks approval")).toBeVisible();
    await page.getByRole("button", { name: `Set the amount for Silangan Crew on ${missing.jobReference}` }).click();
    const form = dialog(page, `Amount for ${missing.jobReference}`);
    await form.getByRole("button", { name: "Save amount" }).click();
    await expect(form).toContainText("Enter the amount in pesos.");
    await form.getByLabel("Agreed amount (₱)").fill("1,234.50");
    await form.getByRole("button", { name: "Save amount" }).click();
    await expect(form).toBeHidden();
    await expect(page.getByText(`${peso(123_450)} agreed with Silangan Crew`)).toBeVisible();
    await expect(page.getByText("Blocks approval")).toHaveCount(0);
    const row = page.getByRole("list", { name: "Pay statements" }).getByRole("link", { name: /Silangan Crew/ });
    await expect(row).toContainText(peso(sub.payoutMinor + 123_450));
    await expect(row).not.toContainText("Amount missing");

    // Before approval the job sheet can still change it.
    await page.goto(`/jobs?open=${missing.jobId}`);
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText(`${peso(123_450)} agreed`);
    await sheet.getByRole("button", { name: "Change the amount for Silangan Crew" }).click();
    const change = dialog(page, `Amount for ${missing.jobReference}`);
    await change.getByLabel("Agreed amount (₱)").fill("2000");
    await change.getByRole("button", { name: "Save amount" }).click();
    await expect(change).toBeHidden();
    await expect(sheet).toContainText(`${peso(200_000)} agreed`);

    // "Use standard rate": they have none, so the amount is missing again and approval is blocked again.
    await sheet.getByRole("button", { name: "Change the amount for Silangan Crew" }).click();
    await change.getByRole("button", { name: "Use standard rate" }).click();
    await expect(page.getByText("Silangan Crew gets their standard rate for this job")).toBeVisible();
    await expect(sheet).toContainText("Standard rate per job");
    await openStatement(page, sub.id, sub.userName);
    await expect(actions(page).getByRole("button", { name: /^Approve / })).toBeDisabled();
    await page.goto(`/jobs?open=${missing.jobId}`);
    await sheet.getByRole("button", { name: "Change the amount for Silangan Crew" }).click();
    await change.getByLabel("Agreed amount (₱)").fill("2,000.00");
    await change.getByRole("button", { name: "Save amount" }).click();
    await expect(change).toBeHidden();

    await openStatement(page, sub.id, sub.userName);
    await actions(page).getByRole("button", { name: `Approve ${peso(sub.payoutMinor + 200_000)}` }).click();
    await dialog(page, "Approve pay for Silangan Crew?").getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(`Approved ${peso(sub.payoutMinor + 200_000)} for Silangan Crew`)).toBeVisible();
    await expect(slip(page)).toContainText("self-billing invoice");

    await page.goto(`/jobs?open=${missing.jobId}`);
    await expect(sheet).toContainText("On approved pay, so it can’t change");
    await expect(sheet.getByRole("button", { name: /amount for Silangan Crew/i })).toHaveCount(0);
  });
});

test.describe("commission rules", () => {
  test("the owner adds a tiered rule, cannot add it twice, and stops it", async ({ page }) => {
    await page.goto("/pay/rules");
    await loaded(page.getByRole("region", { name: "In force now" })).toBeVisible();

    const addTiered = async () => {
      await page.getByRole("button", { name: "New rule" }).click();
      const sheet = dialog(page, "New commission rule");
      await sheet.getByRole("radio", { name: "Steps" }).click();
      await sheet.getByRole("button", { name: "Add a step" }).click();
      await sheet.getByLabel("Up to (₱)").nth(0).fill("2000");
      await sheet.getByLabel("Up to (₱)").nth(1).fill("6000");
      for (const [i, rate] of ["5", "7.5", "10"].entries()) await sheet.getByLabel("Percent", { exact: true }).nth(i).fill(rate);
      // 2,000 at 5% + 3,000 at 7.5% of a ₱5,000 job.
      await expect(sheet).toContainText(`A ${peso(500_000)} job pays ${peso(32_500)}.`);
      await sheet.getByRole("button", { name: "Add rule" }).click();
      return sheet;
    };
    const first = await addTiered();
    await expect(first).toBeHidden();
    await expect(page.getByText("Rule added")).toBeVisible();
    const active = page.getByRole("region", { name: "In force now" });
    const added = active.getByRole("listitem").filter({ hasText: "Cleaners, any cleaning" });
    await expect(added).toContainText("5% to 10%");
    await expect(added).toContainText(`5% up to ${peso(200_000)}, then 7.5% up to ${peso(600_000)}, then 10% on anything above ${peso(600_000)}`);

    const second = await addTiered();
    await expect(second.getByRole("alert")).toContainText("already a rule");
    await second.getByRole("button", { name: "Cancel" }).click();

    // The clock is frozen, so the rule started at this very instant: a minute later it can be stopped "today".
    await page.clock.setFixedTime(new Date("2026-12-07T11:31:00+08:00"));
    await page.getByRole("button", { name: "Set the end of the rule for Cleaners, any cleaning" }).click();
    const end = dialog(page, "Stop this rule?");
    await end.getByLabel("Stops from").fill("2026-12-01");
    await expect(end.getByRole("button", { name: "Stop the rule" }), "a rule cannot stop in the past").toBeDisabled();
    await end.getByLabel("Stops from").fill("2026-12-07");
    await end.getByRole("button", { name: "Stop the rule" }).click();
    await expect(end).toBeHidden();
    await expect(page.getByText("End date saved")).toBeVisible();
    await expect(page.getByRole("region", { name: "Ended" }).getByRole("listitem").filter({ hasText: "Cleaners, any cleaning" })).toContainText("stops Dec 7, 2026");
    await expect(active).not.toContainText("Cleaners, any cleaning");
  });

  test("a fixed rule with a later start is listed as starting later, and a bad amount or past date is refused", async ({ page }) => {
    await page.goto("/pay/rules");
    await page.getByRole("button", { name: "New rule" }).click();
    const sheet = dialog(page, "New commission rule");
    await sheet.getByRole("radio", { name: "Fixed amount" }).click();
    await sheet.getByLabel("Starts on").fill("2026-12-06");
    await sheet.getByRole("button", { name: "Add rule" }).click();
    await expect(sheet).toContainText("Enter the amount in pesos.");
    await expect(sheet).toContainText("A rule can’t start in the past.");
    await sheet.getByLabel("Amount for each job (₱)").fill("250");
    await sheet.getByLabel("Starts on").fill("2027-02-01");
    await sheet.getByRole("button", { name: "Add rule" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("region", { name: "Starting later" }).getByRole("listitem").filter({ hasText: peso(25_000) })).toContainText("Starts Feb 1, 2027");
  });

  // Defect (roles/qa/reports/2026-12-26-phase4c-pay.md, W1): for a rule that has not started, the earliest date offered is its
  // start day, which the same form then calls invalid: the dialog opens with an error and a dead button.
  test.fail("the end dialog of a rule that starts later opens with a date it accepts", async ({ page }) => {
    await page.goto("/pay/rules");
    await page.getByRole("button", { name: "Set the end of the rule for Cleaners, Carpet care" }).click();
    await expect(dialog(page, "Stop this rule?").getByRole("button", { name: "Stop the rule" })).toBeEnabled({ timeout: 3_000 });
  });

  test.describe("as a city manager", () => {
    test.use({ persona: "aurelia" });

    test("the rules can be read but not changed", async ({ page }) => {
      await page.goto("/pay/rules");
      await loaded(page.getByRole("region", { name: "In force now" })).toBeVisible();
      await expect(page.getByRole("button", { name: "New rule" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Set the end of the rule/ })).toHaveCount(0);
      await expect(page.getByText("Only the owner can change these.")).toBeVisible();
      const res = await call(page, "POST", "/api/v1/commission-rules", "aurelia", { serviceId: null, role: "STAFF", kind: "PERCENT", rateBps: 5000, effectiveFrom: "2027-01-01T00:00:00.000Z" });
      expect(res.status).toBe(403);
    });
  });
});

interface Mine { netMinor: number; payoutMinor: number; status: string; lines: Record<string, unknown>[] }
const MY_KEYS = ["approvedAt", "currency", "id", "lines", "netMinor", "number", "paidAt", "payoutMinor", "periodEnd", "periodStart", "status"];
const MY_LINE_KEYS = ["amountMinor", "completedAt", "jobReference", "kind", "reason", "serviceName"];

for (const persona of ["staff", "sub"] as const) {
  test.describe(`My pay for ${persona}`, () => {
    test.use({ persona });

    test("shows only their own amounts: no rate, base or price, on screen, in print or in the answer", async ({ page }) => {
      await page.goto("/my-pay");
      const periods = page.getByRole("list", { name: "Pay periods" }).getByRole("button");
      await loaded(periods.first()).toBeVisible();
      const mine = (await call<Mine[]>(page, "GET", "/api/v1/me/pay-statements", persona)).body;
      expect(mine.length).toBeGreaterThan(0);
      for (const s of mine) {
        expect(Object.keys(s).sort()).toEqual(MY_KEYS);
        for (const l of s.lines) expect(Object.keys(l).sort()).toEqual(MY_LINE_KEYS);
        expect(s.status).not.toBe("DRAFT");
      }
      await expect(periods).toHaveCount(mine.length);

      const allowed = new Set(mine.flatMap((s) => [s.netMinor, s.payoutMinor, ...s.lines.map((l) => l.amountMinor as number)]).map((n) => peso(Math.abs(n))));
      const check = async (where: Locator) => {
        const text = await where.innerText();
        expect(text).not.toMatch(/%|commission on|split \d|VAT|price|\brate\b/i);
        for (const amount of text.match(/₱[\d,]+\.\d{2}/g) ?? []) expect([...allowed], `${amount} is one of their own amounts`).toContain(amount);
      };
      for (let i = 0; i < mine.length; i++) {
        await periods.nth(i).click();
        await expect(periods.nth(i)).toHaveAttribute("aria-current", "true");
        await expect(slip(page)).toContainText(peso(mine[i]!.payoutMinor));
        await check(page.getByRole("main"));
      }
      await page.getByRole("button", { name: "Print", exact: true }).click();
      await check(dialog(page, "Print pay slip"));

      for (const path of ["/api/v1/pay-runs", "/api/v1/commission-rules"]) expect((await call(page, "GET", path, persona)).status).toBe(403);
    });
  });
}

/** W2 below is pinned on its own, so that everything else axe knows stays enforced. */
const KNOWN_RULE = "label-content-name-mismatch";
const scanExceptKnown = async (page: Page) => (await scan(page)).filter((v) => v.rule !== KNOWN_RULE);

test.describe("accessibility and phone width", () => {
  test.describe.configure({ timeout: 120_000 });

  /** The five screens, with real content on them: the draft run and the partner statement that still has a warning. */
  async function screens(page: Page) {
    const run = await aureliaDraft(page);
    const sub = run.byName("Silangan Crew");
    const bea = run.byName("Bea Santillan");
    return [
      { path: "/pay", ready: () => page.getByRole("list", { name: "Pay run list" }) },
      { path: `/pay/runs/${run.id}`, ready: () => page.getByRole("list", { name: "Pay statements" }) },
      { path: `/pay/statements/${bea.id}`, ready: () => slip(page).getByRole("list", { name: "Lines" }) },
      { path: `/pay/statements/${sub.id}`, ready: () => actions(page) },
      { path: "/pay/rules", ready: () => page.getByRole("region", { name: "In force now" }) },
    ];
  }

  for (const theme of ["light", "dark"] as const) {
    test.describe(theme, () => {
      test.use({ theme });

      test(`axe finds nothing on the manager's pay screens and dialogs (${theme})`, async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
        const all = await screens(page);
        for (const screen of all) {
          await page.goto(screen.path);
          await loaded(screen.ready()).toBeVisible();
          await loaded(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
          await settled(page);
          expect.soft(await scanExceptKnown(page), screen.path).toEqual([]);
        }
        await page.goto(all[2]!.path);
        await actions(page).getByRole("button", { name: "Add an adjustment" }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await settled(page);
        expect.soft(await scanExceptKnown(page), "adjustment dialog").toEqual([]);
        await page.goto(all[4]!.path);
        await page.getByRole("button", { name: "New rule" }).click();
        await page.getByRole("radio", { name: "Steps" }).click();
        await settled(page);
        expect.soft(await scanExceptKnown(page), "new rule sheet").toEqual([]);
      });

      test.describe("crew", () => {
        test.use({ persona: "staff" });

        test(`axe finds nothing on My pay (${theme})`, async ({ page }) => {
          await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
          await page.goto("/my-pay");
          await loaded(slip(page)).toBeVisible();
          await settled(page);
          expect(await scan(page)).toEqual([]);
        });
      });
    });
  }

  // Defect (same report, W2; WCAG 2.5.3 label in name): "Set amount", "End rule", "Change end" and "Change amount" are renamed by an
  // aria-label that does not contain the words on the button, so someone using voice control cannot press what they read.
  test.fail("button names on the run and rules screens contain the words on the button", async ({ page }) => {
    const all = await screens(page);
    for (const screen of [all[1]!, all[4]!]) {
      await page.goto(screen.path);
      await loaded(screen.ready()).toBeVisible();
      await settled(page);
      expect.soft((await scan(page)).filter((v) => v.rule === KNOWN_RULE), screen.path).toEqual([]);
    }
  });

  test.describe("360px", () => {
    test.use({ viewport: { width: 360, height: 800 } });

    async function fits(page: Page, where: string) {
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${where}: page`).toBeLessThanOrEqual(0);
      for (const d of await page.getByRole("dialog").all()) expect.soft(await d.evaluate((el) => el.scrollWidth - el.clientWidth), `${where}: dialog`).toBeLessThanOrEqual(0);
    }

    test("the manager's pay screens and dialogs do not scroll sideways", async ({ page }) => {
      const all = await screens(page);
      for (const screen of all) {
        await page.goto(screen.path);
        await loaded(screen.ready()).toBeVisible();
        await settled(page);
        await fits(page, screen.path);
      }
      await page.goto(all[2]!.path);
      await actions(page).getByRole("button", { name: "Add an adjustment" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await settled(page);
      await fits(page, "adjustment dialog");
      await page.goto(all[4]!.path);
      await page.getByRole("button", { name: "New rule" }).click();
      await page.getByRole("radio", { name: "Steps" }).click();
      await settled(page);
      await fits(page, "new rule sheet");
    });

    for (const persona of ["staff", "sub", "aurelia"] as const) {
      test.describe(persona, () => {
        test.use({ persona });
        test(`My pay does not scroll sideways for ${persona}`, async ({ page }) => {
          await page.goto("/my-pay");
          await loaded(slip(page)).toBeVisible();
          await settled(page);
          await fits(page, "/my-pay");
          await page.getByRole("button", { name: "Print", exact: true }).click();
          await expect(page.getByRole("dialog")).toBeVisible();
          await settled(page);
          await fits(page, "print dialog");
        });
      });
    }
  });
});
