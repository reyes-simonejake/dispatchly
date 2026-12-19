/**
 * The crew's phone screens against the REAL API: the address window on screen (SEC-32) and the finish flow (start, tick, finish), including the
 * regression for "I'm finished" opening on an optimistic tick (PR #72: it now waits for the last tick to be saved).
 * Jobs are created through the API relative to now; the API-level matrix is in site-window.spec.ts.
 */
import { randomInt } from "node:crypto";
import { expect, request as playwrightRequest, test, type APIRequestContext, type Page } from "@playwright/test";
import { API_URL, newContext, signIn, STAFF_A, USERS } from "../fixtures/real";
import { ADDRESS_LINES, body, bookJob, type Caller, closeOwner, firstCustomerId, inHours, ownerUpdateJob, signInAs } from "../fixtures/jobs";

test.describe.configure({ mode: "serial" });

let api: APIRequestContext;
let manager: Caller;
let staff: Caller;
let sub: Caller;
let customerId = "";
const street = () => `${randomInt(100, 999)} Qa Phone Road`;
const PHONE = { width: 360, height: 740 };

test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  manager = await signInAs(api, USERS.managerA);
  staff = await signInAs(api, STAFF_A["Bea Guevarra"]!);
  sub = await signInAs(api, USERS.subcontractor);
  customerId = await firstCustomerId(manager);
});
test.afterAll(async () => {
  await closeOwner();
  await api.dispose();
});

/** The job page of one job, as that person, on a phone. */
async function openAs(browser: Parameters<typeof newContext>[0], email: string, jobId: string) {
  const context = await newContext(browser, { viewport: PHONE, hasTouch: true });
  const page = await context.newPage();
  await signIn(page, email, `/today/${jobId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return { page, context };
}
const where = (page: Page) => page.getByRole("region", { name: "Where" });

test.describe("the address on the job page (SEC-32)", () => {
  test("a job more than 24 hours away says when the address shows, and shows no address, contact, access note or map", async ({ browser }) => {
    const line1 = street();
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, inHours(25), line1);
    const { page, context } = await openAs(browser, STAFF_A["Bea Guevarra"]!, jobId);
    const note = page.getByTestId("crew-address-hidden");
    await expect(note).toBeVisible();
    await expect(note).toContainText("Address shows 24 hours before the job");
    await expect(note).toContainText(/Available from/);
    const main = page.getByRole("main");
    await expect(main).not.toContainText(line1);
    await expect(main).not.toContainText(ADDRESS_LINES.contactName);
    await expect(main).not.toContainText(ADDRESS_LINES.accessNotes);
    await expect(page.getByRole("link", { name: /Directions/ })).toHaveCount(0);
    await expect(page.locator('a[href*="openstreetmap"]')).toHaveCount(0);
    // The rest of the job is there: checklist and the start button.
    await expect(page.getByRole("heading", { name: "Checklist" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start cleaning" })).toBeVisible();
    await context.close();
  });

  test("a partner team member sees the same hidden state", async ({ browser }) => {
    const line1 = street();
    const { jobId } = await bookJob(api, manager, customerId, sub.userId, inHours(30), line1);
    const { page, context } = await openAs(browser, USERS.subcontractor, jobId);
    await expect(page.getByTestId("crew-address-hidden")).toContainText("Address shows 24 hours before the job");
    await expect(page.getByRole("main")).not.toContainText(line1);
    await context.close();
  });

  test("inside the window the street, contact, access note and a Directions link show", async ({ browser }) => {
    const line1 = street();
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, inHours(3), line1);
    const { page, context } = await openAs(browser, STAFF_A["Bea Guevarra"]!, jobId);
    const main = page.getByRole("main");
    await expect(main).toContainText(line1);
    await expect(main).toContainText(ADDRESS_LINES.contactName);
    await expect(main).toContainText(ADDRESS_LINES.accessNotes);
    await expect(page.getByTestId("crew-address-hidden")).toHaveCount(0);
    const directions = page.getByRole("link", { name: /Directions/ });
    await expect(directions).toHaveAttribute("href", new RegExp(`openstreetmap.*${encodeURIComponent(line1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    await context.close();
  });

  test("48 hours after the job ended the page says 'No longer available' and shows nothing of the address", async ({ browser }) => {
    const line1 = street();
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, inHours(3), line1);
    await ownerUpdateJob(jobId, `"status" = 'DONE', "scheduledStart" = now() - interval '53 hours', "scheduledEnd" = now() - interval '51 hours', "startedAt" = now() - interval '52 hours', "completedAt" = now() - interval '49 hours'`);
    const { page, context } = await openAs(browser, STAFF_A["Bea Guevarra"]!, jobId);
    const note = page.getByTestId("crew-address-hidden");
    await expect(note).toContainText("No longer available");
    await expect(page.getByRole("main")).not.toContainText(line1);
    await expect(page.getByRole("main")).not.toContainText(ADDRESS_LINES.accessNotes);
    await expect(page.getByRole("link", { name: /Directions/ })).toHaveCount(0);
    await context.close();
  });

  test("a job that ended less than 48 hours ago still shows the address", async ({ browser }) => {
    const line1 = street();
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, inHours(3), line1);
    await ownerUpdateJob(jobId, `"status" = 'DONE', "scheduledStart" = now() - interval '30 hours', "scheduledEnd" = now() - interval '28 hours', "startedAt" = now() - interval '29 hours', "completedAt" = now() - interval '26 hours'`);
    const { page, context } = await openAs(browser, STAFF_A["Bea Guevarra"]!, jobId);
    await expect(page.getByRole("main")).toContainText(line1);
    await expect(page.getByTestId("crew-address-hidden")).toHaveCount(0);
    await context.close();
  });
});

test.describe("start, tick and finish on a phone", () => {
  const farStart = () => inHours(24 * randomInt(40, 340) + randomInt(0, 20));

  /**
   * Starts the job and waits until the screen has the started job (the "I'm finished" button only exists for a started job).
   * The steps can be ticked before Start has answered, but the answer to Start then replaces the page's copy of the job with one that
   * does not have that tick yet. CI runs 50027968663 and 50369908822 clicked the first step 80 ms after Start; the step showed as ticked,
   * went back to "Needed" when Start answered, and the next click on "the first needed step" ticked it off again (Expected 3, Received 5).
   * See the test.fail below for the screen's side of that.
   */
  async function startCleaning(page: Page) {
    await page.getByRole("button", { name: "Start cleaning" }).click();
    await expect(page.getByRole("button", { name: "I’m finished" })).toBeVisible();
  }

  /** Ticks every "Needed before you can finish" step but the last one; returns the locator of the steps still needed. */
  async function tickAllButLast(page: Page) {
    const needed = page.getByRole("listitem").filter({ hasText: "Needed before you can finish" });
    await expect(needed.first()).toBeVisible();
    // Absolute targets, not "the count I read just now minus one": CI run 50027968663 read a count of 5 when the screen had 4 (2 of 5 ticks were
    // saved and 3 were needed), so the relative target 4 could never be reached.
    const total = await needed.count();
    for (let left = total - 1; left >= 1; left--) {
      await needed.first().locator("label").click();
      await expect(needed).toHaveCount(left);
    }
    return needed;
  }

  test("start, tick the required steps, finish: the job is DONE in the database and the page says so", async ({ browser }) => {
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, farStart(), street());
    const { page, context } = await openAs(browser, STAFF_A["Bea Guevarra"]!, jobId);
    await startCleaning(page);
    const finish = page.getByRole("button", { name: "I’m finished" });
    await expect(finish).toBeDisabled();
    await expect(page.getByTestId("finish-reason")).toBeVisible();
    const needed = await tickAllButLast(page);
    await needed.first().locator("label").click();
    await expect(needed).toHaveCount(0);
    await expect(finish).toBeEnabled();
    await finish.click();
    await expect(page.getByTestId("crew-action-bar")).toHaveCount(0);
    await expect(page.getByText(/^Finished /)).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(/₱|PHP|VAT|invoice|commission/i);
    expect((await (await manager.get(`/jobs/${jobId}`)).json()).status).toBe("DONE");
    await context.close();
  });

  test("REGRESSION (#72): 'I'm finished' stays shut while the last tick is still being saved, and no finish is sent early", async ({ browser }) => {
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, farStart(), street());
    const { page, context } = await openAs(browser, STAFF_A["Bea Guevarra"]!, jobId);
    await startCleaning(page);
    const finish = page.getByRole("button", { name: "I’m finished" });
    const needed = await tickAllButLast(page);

    // Hold the save of the last tick until the test lets it go, so the screen shows the tick before the server has it.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let holding = false;
    const finishRequests: string[] = [];
    await page.route(
      (url) => url.origin === API_URL && /\/crew\/jobs\/[^/]+\/checklist\//.test(url.pathname),
      async (route) => {
        if (holding && route.request().method() === "PATCH") await held;
        await route.continue();
      },
    );
    page.on("request", (r) => r.url().endsWith(`/crew/jobs/${jobId}/finish`) && finishRequests.push(r.method()));

    holding = true;
    await needed.first().locator("label").click();
    await expect(needed).toHaveCount(0); // the tick shows at once (optimistic)
    await expect(page.locator("#finish-saving")).toHaveText("Saving your last tick…");
    await expect(finish).toBeDisabled();
    expect(finishRequests).toHaveLength(0);

    release();
    await expect(page.locator("#finish-saving")).toHaveCount(0);
    await expect(finish).toBeEnabled();
    await finish.click();
    await expect(page.getByText(/^Finished /)).toBeVisible();
    expect(finishRequests).toEqual(["POST"]);
    expect((await (await manager.get(`/jobs/${jobId}`)).json()).status).toBe("DONE");
    await context.close();
  });

  // Found while reproducing the CI flake. Not a finish-gating hole (the server counts the saved ticks and "I'm finished" stays shut while a save
  // is in flight), but the screen shows the wrong "Needed" list: handoffs/2026-12-19-qa-to-frontend-start-answer-reverts-tick.md.
  test.fail("DEFECT: a step ticked while Start is still answering goes back to 'Needed' when Start answers", async ({ browser }) => {
    test.info().annotations.push({ type: "handoff", description: "2026-12-19-qa-to-frontend-start-answer-reverts-tick" });
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, farStart(), street());
    const { page, context } = await openAs(browser, STAFF_A["Bea Guevarra"]!, jobId);
    const gates: Array<() => void> = [];
    const gate = () => new Promise<void>((resolve) => gates.push(resolve));
    const startAnswers = gate();
    const tickSaved = gate();
    try {
      // Start reaches the server but its answer is held; the tick's save is held too, so no re-read of the job can repair the screen meanwhile.
      await page.route(`${API_URL}/crew/jobs/${jobId}/start`, async (route) => {
        const answer = await route.fetch();
        await startAnswers;
        await route.fulfill({ response: answer });
      });
      await page.route(
        (url) => url.origin === API_URL && /\/crew\/jobs\/[^/]+\/checklist\//.test(url.pathname),
        async (route) => {
          if (route.request().method() === "PATCH") await tickSaved;
          await route.continue();
        },
      );
      await page.getByRole("button", { name: "Start cleaning" }).click();
      const needed = page.getByRole("listitem").filter({ hasText: "Needed before you can finish" });
      const total = await needed.count();
      await needed.first().locator("label").click();
      await expect(needed).toHaveCount(total - 1); // ticked at once
      gates[0]!(); // Start answers
      await expect(page.getByRole("button", { name: "I’m finished" })).toBeVisible();
      // The tick is still being saved and is still the person's tick: it must stay shown as done.
      await expect(needed).toHaveCount(total - 1, { timeout: 3_000 });
    } finally {
      gates.forEach((release) => release());
      await context.close();
    }
  });
});
void body;
