/**
 * Reopening a finished job on the REAL API (SEC-35, PRs #65 and #72): the manager says why (3 to 500 characters), the API refuses anything
 * else with 400, the crew cannot reopen, and the audit row keeps the reason AND the old finish time and on-site minutes (the pay basis,
 * which the database clears on reopen). Then the same on screen: the job board and the job sheet both ask for the reason first.
 */
import { randomInt } from "node:crypto";
import { expect, request as playwrightRequest, test, type APIRequestContext } from "@playwright/test";
import { newContext, signIn, STAFF_A, USERS } from "../fixtures/real";
import { body, bookJob, type Caller, closeOwner, finishJob, firstCustomerId, freeRecentStart, freeWorkingStart, ownerRows, ownerUpdateJob, signInAs } from "../fixtures/jobs";

test.describe.configure({ mode: "serial" });

let api: APIRequestContext;
let manager: Caller;
let managerB: Caller;
let sub: Caller;
let customerId = "";
/** Far-away, random start inside the partner person's working hours (a reopen is checked against them too, PR #78): a reopen is checked against the calendar of the crew person like a booking, so the test jobs must not collide with each other or with a rerun. */
const farStart = () => freeWorkingStart(sub.userId, 40, 340);
const address = () => `${randomInt(100, 999)} Qa Reopen Road`;

async function finishedJob(start?: Date) {
  start ??= await farStart();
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
    const running = await bookJob(api, manager, customerId, sub.userId, await farStart(), address());
    expect((await sub.post(`/crew/jobs/${running.jobId}/start`)).status()).toBe(200);
    const open = await manager.post(`/jobs/${running.jobId}/reopen`, { reason: "It is already open" });
    expect(open.status(), await body(open)).toBe(409);
    expect((await open.json()).code).toBe("job_invalid_transition");
    const cancelled = await bookJob(api, manager, customerId, sub.userId, await farStart(), address());
    expect((await manager.post(`/jobs/${cancelled.jobId}/cancel`, { reason: "Qa: customer cancelled" })).status()).toBe(200);
    const closed = await manager.post(`/jobs/${cancelled.jobId}/reopen`, { reason: "A cancelled job stays cancelled" });
    expect(closed.status(), await body(closed)).toBe(409);
    expect((await closed.json()).code).toBe("job_closed");
  });

  // Fixed in PR #78 (it used to answer 200 and start the job). The status is checked before any clash, so an override cannot start it either.
  test("a job that was never started cannot be 'reopened' (409 job_invalid_transition), and the reopen route does not start it, with or without an override", async () => {
    const booked = await bookJob(api, manager, customerId, sub.userId, await farStart(), address());
    const r = await manager.post(`/jobs/${booked.jobId}/reopen`, { reason: "Not finished yet" });
    expect(r.status(), await body(r)).toBe(409);
    expect((await r.json()).code).toBe("job_invalid_transition");
    const forced = await manager.post(`/jobs/${booked.jobId}/reopen`, { reason: "Not finished yet", override: { reason: "Qa: an override must not start it" } });
    expect(forced.status(), await body(forced)).toBe(409);
    expect((await forced.json()).code).toBe("job_invalid_transition");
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

test.describe("a reopen that clashes with the crew person's other job (PR #78)", () => {
  /** A finished job whose crew person also has a SCHEDULED job in the same time (booked with a manager override), so reopening it clashes. */
  async function finishedWithClash(crew: Caller = sub) {
    const start = await farStart();
    const first = await bookJob(api, manager, customerId, crew.userId, start, address());
    const other = await bookJob(api, manager, customerId, crew.userId, start, address());
    await finishJob(crew, first.jobId);
    expect((await (await manager.get(`/jobs/${first.jobId}`)).json()).status).toBe("DONE");
    return { jobId: first.jobId, otherJobId: other.jobId };
  }
  // Cases 1, 3, 4 and 6 change nothing, so they share one finished job with a clash (the checklist route is rate limited per person).
  let shared: { jobId: string; otherJobId: string };
  test.beforeAll(async () => {
    shared = await finishedWithClash();
  });
  const reopenAudit = (jobId: string) => ownerRows<{ reason: string | null; before: { status: string } | null; after: { status: string; overridden?: boolean; overrideReason?: string } | null }>(`SELECT "reason", "before", "after" FROM audit_logs WHERE "entity" = 'job' AND "entityId" = $1 AND "action" = 'OVERRIDE' AND "before"->>'status' = 'DONE'`, jobId);
  const statusOf = async (jobId: string) => (await (await manager.get(`/jobs/${jobId}`)).json()).status as string;

  test("1. a clash is a 409 schedule_conflict with overrideAllowed, and the job stays DONE", async () => {
    const { jobId } = shared;
    const r = await manager.post(`/jobs/${jobId}/reopen`, { reason: "Customer says a room was missed" });
    expect(r.status(), await body(r)).toBe(409);
    expect(await r.json()).toMatchObject({ code: "schedule_conflict", overrideAllowed: true });
    expect(await statusOf(jobId)).toBe("DONE");
    expect(await reopenAudit(jobId)).toHaveLength(0);
  });

  test("2. the same request with an override reason reopens it and the audit row holds both reasons", async () => {
    const { jobId } = await finishedWithClash();
    const reason = `Customer says a room was missed ${randomInt(1000, 9999)}`;
    const overrideReason = `Crew is next door, the later visit can wait ${randomInt(1000, 9999)}`;
    const r = await manager.post(`/jobs/${jobId}/reopen`, { reason, override: { reason: overrideReason } });
    expect(r.status(), await body(r)).toBe(200);
    expect((await r.json()).status).toBe("IN_PROGRESS");
    const rows = await reopenAudit(jobId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reason).toBe(reason);
    expect(rows[0]!.after).toMatchObject({ status: "IN_PROGRESS", overridden: true, overrideReason });
  });

  test("3. an override with no usable reason is 400 validation_failed (not 422) and nothing changes", async () => {
    const { jobId } = shared;
    const attempts: Array<[string, unknown]> = [
      ["no reason", {}],
      ["1 character", { reason: "a" }],
      ["4 characters", { reason: "abcd" }],
      ["a NUL character", { reason: "Crew is next door\u0000" }],
      ["501 characters", { reason: "z".repeat(501) }],
      ["an extra field", { reason: "Crew is next door", force: true }],
    ];
    for (const [label, override] of attempts) {
      const r = await manager.post(`/jobs/${jobId}/reopen`, { reason: "Customer says a room was missed", override });
      expect(r.status(), `${label}: ${await body(r)}`).toBe(400);
      expect((await r.json()).code, label).toBe("validation_failed");
    }
    expect(await statusOf(jobId)).toBe("DONE");
    expect(await reopenAudit(jobId)).toHaveLength(0);
  });

  test("4. the crew cannot reopen, with or without an override (STAFF and SUBCONTRACTOR: 403)", async () => {
    const { jobId } = shared;
    const staff = await signInAs(api, STAFF_A["Bea Guevarra"]!);
    for (const [who, caller] of [["SUBCONTRACTOR", sub], ["STAFF", staff]] as const) {
      for (const data of [{ reason: "I finished too early" }, { reason: "I finished too early", override: { reason: "I decide myself, thanks" } }]) {
        const r = await caller.post(`/jobs/${jobId}/reopen`, data);
        expect(r.status(), `${who} ${JSON.stringify(data)}: ${await body(r)}`).toBe(403);
      }
    }
    expect(await statusOf(jobId)).toBe("DONE");
  });

  test("5. a SCHEDULED or IN_PROGRESS job is 409 job_invalid_transition and is not started; a CANCELLED one is 409 job_closed", async () => {
    const scheduled = await bookJob(api, manager, customerId, sub.userId, await farStart(), address());
    const running = await bookJob(api, manager, customerId, sub.userId, await farStart(), address());
    expect((await sub.post(`/crew/jobs/${running.jobId}/start`)).status()).toBe(200);
    const cancelled = await bookJob(api, manager, customerId, sub.userId, await farStart(), address());
    expect((await manager.post(`/jobs/${cancelled.jobId}/cancel`, { reason: "Qa: customer cancelled" })).status()).toBe(200);
    for (const [job, code, still] of [[scheduled, "job_invalid_transition", "SCHEDULED"], [running, "job_invalid_transition", "IN_PROGRESS"], [cancelled, "job_closed", "CANCELLED"]] as const) {
      for (const data of [{ reason: "Trying to reopen it" }, { reason: "Trying to reopen it", override: { reason: "Qa: an override changes nothing here" } }]) {
        const r = await manager.post(`/jobs/${job.jobId}/reopen`, data);
        expect(r.status(), `${still}: ${await body(r)}`).toBe(409);
        expect((await r.json()).code, still).toBe(code);
      }
      expect(await statusOf(job.jobId)).toBe(still);
    }
  });

  test("6. another city's manager gets 404 and cannot override", async () => {
    const { jobId } = shared;
    for (const data of [{ reason: "Not my city to reopen" }, { reason: "Not my city to reopen", override: { reason: "Not my city to override" } }]) {
      const r = await managerB.post(`/jobs/${jobId}/reopen`, data);
      expect(r.status(), await body(r)).toBe(404);
    }
    expect(await statusOf(jobId)).toBe("DONE");
    expect(await reopenAudit(jobId)).toHaveLength(0);
  });

  test("7. with no clash a reopen works without an override, and an unneeded override is ignored (plain audit row, no OVERRIDE)", async () => {
    // A far-away slot inside working hours where nothing else is booked for this person.
    const free = await finishedJob();
    const r = await manager.post(`/jobs/${free.jobId}/reopen`, { reason: "Customer says a room was missed", override: { reason: "Qa: an override that is not needed" } });
    expect(r.status(), await body(r)).toBe(200);
    expect((await r.json()).status).toBe("IN_PROGRESS");
    expect(await reopenAudit(free.jobId)).toHaveLength(0);
    expect(await auditOf(free.jobId)).toHaveLength(1);
  });
});

test.describe("on screen (manager, real API)", () => {
  /** The board only shows jobs from the last 7 days to the next 15, so a finished test job is moved to a free slot a few days back (a reopen must not overlap the person's other active jobs). */
  async function recentFinishedJob() {
    const job = await finishedJob();
    const start = await freeRecentStart(sub.userId);
    const at = (plusHours: number) => `'${new Date(start.getTime() + plusHours * 3_600_000).toISOString()}'::timestamptz`;
    await ownerUpdateJob(job.jobId, `"scheduledStart" = ${at(0)}, "scheduledEnd" = ${at(2)}, "startedAt" = ${at(0)}, "completedAt" = ${at(2)}`);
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
