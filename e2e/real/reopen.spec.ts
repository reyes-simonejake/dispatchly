/**
 * Reopening a finished job on the REAL API (SEC-35, PRs #65 and #72): the manager says why (3 to 500 characters), the API refuses anything
 * else with 400, the crew cannot reopen, and the audit row keeps the reason AND the old finish time and on-site minutes (the pay basis,
 * which the database clears on reopen). Then the same on screen: the job board and the job sheet both ask for the reason first.
 */
import { randomInt } from "node:crypto";
import { expect, request as playwrightRequest, test, type APIRequestContext } from "@playwright/test";
import { newContext, signIn, USERS } from "../fixtures/real";
import { body, bookJob, type Caller, closeOwner, finishJob, firstCustomerId, inHours, ownerRows, ownerUpdateJob, signInAs } from "../fixtures/jobs";

test.describe.configure({ mode: "serial" });

let api: APIRequestContext;
let manager: Caller;
let managerB: Caller;
let sub: Caller;
let customerId = "";
/** Far-away, random start: a reopen is checked against the calendar of the crew person like a booking, so the test jobs must not collide with each other or with a rerun. */
const farStart = () => inHours(24 * randomInt(40, 340) + randomInt(0, 20));
const address = () => `${randomInt(100, 999)} Qa Reopen Road`;

async function finishedJob(start: Date = farStart()) {
  const { jobId } = await bookJob(api, manager, customerId, sub.userId, start, address());
  await finishJob(sub, jobId);
  const job = await (await manager.get(`/jobs/${jobId}`)).json();
  expect(job.status).toBe("DONE");
  return { jobId, reference: job.reference as string, completedAt: job.completedAt as string, onSiteMinutes: job.onSiteMinutes as number };
}

const auditOf = (jobId: string) =>
  ownerRows<{ reason: string | null; before: { status: string; completedAt: string | null; onSiteMinutes: number | null } | null; after: { status: string } | null }>(
    `SELECT "reason", "before", "after" FROM audit_logs WHERE "entity" = 'job' AND "entityId" = $1 AND "before"->>'status' = 'DONE' AND "after"->>'status' = 'IN_PROGRESS' ORDER BY "createdAt" DESC`,
    jobId,
  );

test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  manager = await signInAs(api, USERS.managerA);
  managerB = await signInAs(api, USERS.managerB);
  sub = await signInAs(api, USERS.subcontractor);
  customerId = await firstCustomerId(manager);
});
test.afterAll(async () => {
  await closeOwner();
  await api.dispose();
});

test.describe("the API", () => {
  test("a reopen without a reason, with a blank, too short, too long, NUL or extra field answers 400 and the job stays finished", async () => {
    const { jobId } = await finishedJob();
    const attempts: Array<[string, object | undefined]> = [
      ["no body", undefined],
      ["empty object", {}],
      ["blank", { reason: "    " }],
      ["two characters", { reason: "ab" }],
      ["501 characters", { reason: "x".repeat(501) }],
      ["a NUL character", { reason: "Missed room\u0000" }],
      ["an extra field", { reason: "Missed a room", status: "PAID" }],
      ["a number", { reason: 12345 }],
    ];
    for (const [label, data] of attempts) {
      const r = await manager.post(`/jobs/${jobId}/reopen`, data);
      expect(r.status(), `${label}: ${await body(r)}`).toBe(400);
    }
    expect((await (await manager.get(`/jobs/${jobId}`)).json()).status).toBe("DONE");
    expect(await auditOf(jobId)).toHaveLength(0);
  });

  test("the crew cannot reopen, even with a good reason; another city's manager gets 404", async () => {
    const { jobId } = await finishedJob();
    expect((await sub.post(`/jobs/${jobId}/reopen`, { reason: "I finished too early" })).status()).toBe(403);
    expect((await managerB.post(`/jobs/${jobId}/reopen`, { reason: "Not my city to reopen" })).status()).toBe(404);
    expect((await (await manager.get(`/jobs/${jobId}`)).json()).status).toBe("DONE");
  });

  test("a job being cleaned or cancelled cannot be reopened (409)", async () => {
    const running = await bookJob(api, manager, customerId, sub.userId, farStart(), address());
    expect((await sub.post(`/crew/jobs/${running.jobId}/start`)).status()).toBe(200);
    expect((await manager.post(`/jobs/${running.jobId}/reopen`, { reason: "It is already open" })).status()).toBe(409);
    const cancelled = await bookJob(api, manager, customerId, sub.userId, farStart(), address());
    expect((await manager.post(`/jobs/${cancelled.jobId}/cancel`, { reason: "Qa: customer cancelled" })).status()).toBe(200);
    expect((await manager.post(`/jobs/${cancelled.jobId}/reopen`, { reason: "A cancelled job stays cancelled" })).status()).toBe(409);
  });

  // BUG (backend), handoffs/2026-12-16-qa-to-backend-reopen-scheduled.md: POST /jobs/:id/reopen on a SCHEDULED job answers 200 and STARTS the job
  // (SCHEDULED to IN_PROGRESS), although the route is documented "only a DONE job can be reopened" (409). Passes while the bug exists, goes red the
  // day it is fixed: then change test.fail to test.
  test.fail("a job that was never started cannot be 'reopened' (409), and the reopen route does not start it", async () => {
    const booked = await bookJob(api, manager, customerId, sub.userId, farStart(), address());
    const r = await manager.post(`/jobs/${booked.jobId}/reopen`, { reason: "Not finished yet" });
    expect(r.status(), await body(r)).toBe(409);
    expect((await (await manager.get(`/jobs/${booked.jobId}`)).json()).status).toBe("SCHEDULED");
  });

  test("exactly 3 and exactly 500 characters are accepted", async () => {
    const three = await finishedJob();
    const ok3 = await manager.post(`/jobs/${three.jobId}/reopen`, { reason: "abc" });
    expect(ok3.status(), await body(ok3)).toBe(200);
    const five = await finishedJob();
    const ok500 = await manager.post(`/jobs/${five.jobId}/reopen`, { reason: "y".repeat(500) });
    expect(ok500.status(), await body(ok500)).toBe(200);
  });

  test("a reopen is audited with the reason, the old finish time and the old on-site minutes, and clears them on the job", async () => {
    const before = await finishedJob();
    const REASON = `Customer says a room was missed ${randomInt(1000, 9999)}`;
    const r = await manager.post(`/jobs/${before.jobId}/reopen`, { reason: REASON });
    expect(r.status(), await body(r)).toBe(200);
    const after = await r.json();
    expect(after.status).toBe("IN_PROGRESS");
    expect(after.completedAt).toBeNull();

    const rows = await auditOf(before.jobId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reason).toBe(REASON);
    expect(new Date(rows[0]!.before!.completedAt!).getTime()).toBe(new Date(before.completedAt).getTime());
    expect(rows[0]!.before!.onSiteMinutes).toBe(before.onSiteMinutes);
  });
});

test.describe("on screen (manager, real API)", () => {
  /** The board only shows jobs from the last 7 days to the next 15, so a finished test job is moved a few days back, to a random hour. */
  async function recentFinishedJob() {
    const job = await finishedJob();
    const days = randomInt(1, 6);
    const hour = randomInt(0, 20);
    await ownerUpdateJob(job.jobId, `"scheduledStart" = date_trunc('day', now()) - interval '${days} days' + interval '${hour} hours', "scheduledEnd" = date_trunc('day', now()) - interval '${days} days' + interval '${hour + 2} hours', "startedAt" = date_trunc('day', now()) - interval '${days} days' + interval '${hour} hours', "completedAt" = date_trunc('day', now()) - interval '${days} days' + interval '${hour + 2} hours'`);
    return job;
  }

  test("board: dropping a finished job into Cleaning now asks why; a short reason sends nothing; a real one reopens it and is audited", async ({ browser }) => {
    const { jobId, reference } = await recentFinishedJob();
    const context = await newContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const reopens: string[] = [];
    page.on("request", (r) => r.url().endsWith(`/jobs/${jobId}/reopen`) && reopens.push(r.postData() ?? ""));
    await signIn(page, USERS.managerA, `/jobs?view=board&q=${encodeURIComponent(reference)}`);

    const card = page.getByRole("main").getByRole("button", { name: /Finished\.$/ });
    await expect(card).toHaveCount(1);
    await card.focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("status").filter({ hasText: / is over Finished\.$/ })).toBeAttached();
    await expect(async () => {
      await page.keyboard.press("ArrowLeft");
      await expect(page.getByText(/ is over Cleaning now\.$/)).toBeAttached({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("Space");

    const dialog = page.getByTestId("reopen-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Why are you reopening it?").fill("ab");
    await dialog.getByRole("button", { name: "Reopen the job" }).click();
    await expect(dialog.getByText(/at least 3 characters/i).last()).toBeVisible();
    expect(reopens, "a too short reason never leaves the browser").toHaveLength(0);

    const REASON = `Cleaner is still on site ${randomInt(1000, 9999)}`;
    await dialog.getByLabel("Why are you reopening it?").fill(REASON);
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/jobs/${jobId}/reopen`) && r.request().method() === "POST"),
      dialog.getByRole("button", { name: "Reopen the job" }).click(),
    ]);
    expect(response.status()).toBe(200);
    expect(JSON.parse(response.request().postData() ?? "{}")).toEqual({ reason: REASON });
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("main").getByRole("button", { name: /Cleaning now\.$/ })).toHaveCount(1);
    expect((await auditOf(jobId))[0]?.reason).toBe(REASON);
    await context.close();
  });

  test("job sheet: 'Reopen job' asks first; 'Keep it finished' changes nothing; then the reason reopens it", async ({ browser }) => {
    const { jobId, reference } = await recentFinishedJob();
    const context = await newContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await signIn(page, USERS.managerA, `/jobs?view=board&q=${encodeURIComponent(reference)}`);
    await page.getByRole("main").getByRole("button", { name: /Finished\.$/ }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: "Reopen job" }).click();
    const dialog = page.getByTestId("reopen-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep it finished" }).click();
    await expect(dialog).toBeHidden();
    expect((await (await manager.get(`/jobs/${jobId}`)).json()).status).toBe("DONE");

    await sheet.getByRole("button", { name: "Reopen job" }).click();
    await dialog.getByLabel("Why are you reopening it?").fill("The customer wants the oven done too");
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/jobs/${jobId}/reopen`) && r.status() === 200),
      dialog.getByRole("button", { name: "Reopen the job" }).click(),
    ]);
    await expect(dialog).toBeHidden();
    expect((await (await manager.get(`/jobs/${jobId}`)).json()).status).toBe("IN_PROGRESS");
    expect((await auditOf(jobId))[0]?.reason).toBe("The customer wants the oven done too");
    await context.close();
  });
});
