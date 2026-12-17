/**
 * SEC-32 on the REAL API and the real crew screens: the crew (STAFF and SUBCONTRACTOR) see a job's address, contact and access notes only from
 * 24 hours before it starts until 48 hours after it is finished or cancelled. Outside that window the job is still returned (200) with
 * `address: null` and `site.visible: false`. Manager and admin always see it. Source: handoffs/2026-12-15-db-to-qa-sec32.md (matrix rows).
 *
 * Deterministic: every job is created through the API relative to now (margins of 5 minutes or more), and only the "48 hours after" rows
 * need a direct update as the database owner (ownerUpdateJob), because the API cannot move a finished job into the past.
 */
import { randomInt } from "node:crypto";
import { expect, request as playwrightRequest, test, type APIRequestContext } from "@playwright/test";
import { newContext, STAFF_A, submitSignIn, USERS } from "../fixtures/real";
import { ADDRESS_LINES, body, bookJob, type Caller, closeOwner, finishJob, firstCustomerId, inHours, ownerUpdateJob, signInAs } from "../fixtures/jobs";

test.describe.configure({ mode: "serial" });

let api: APIRequestContext;
let manager: Caller;
let managerB: Caller;
let staff: Caller;
let staff2: Caller;
let sub: Caller;
let customerId = "";
const tag = () => `${randomInt(100, 999)} Qa Window Road`;

test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  manager = await signInAs(api, USERS.managerA);
  managerB = await signInAs(api, USERS.managerB);
  staff = await signInAs(api, STAFF_A["Bea Guevarra"]!);
  staff2 = await signInAs(api, STAFF_A["Liza Manalastas"]!);
  sub = await signInAs(api, USERS.subcontractor);
  customerId = await firstCustomerId(manager);
});
test.afterAll(async () => {
  await closeOwner();
  await api.dispose();
});

/** An address shows in full: line, contact and access note. */
async function expectShown(who: Caller, jobId: string) {
  const r = await who.get(`/crew/jobs/${jobId}`);
  expect(r.status(), await body(r)).toBe(200);
  const job = await r.json();
  expect(job.site.visible, "site.visible").toBe(true);
  expect(job.address).toMatchObject({ postcode: "1001", ...ADDRESS_LINES });
  return job;
}
/** A hidden site: 200, address null, nothing of it anywhere in the body, but the job itself is intact. */
async function expectHidden(who: Caller, jobId: string) {
  const r = await who.get(`/crew/jobs/${jobId}`);
  expect(r.status(), await body(r)).toBe(200);
  const raw = await r.text();
  const job = JSON.parse(raw);
  expect(job.site.visible, "site.visible").toBe(false);
  expect(job.address).toBeNull();
  for (const leak of ["Qa Window Road", ADDRESS_LINES.contactName, ADDRESS_LINES.accessNotes, "postcode", "latitude", "longitude"]) expect(raw, leak).not.toContain(leak);
  expect(job.checklist.length, "the rest of the job is still readable").toBeGreaterThan(0);
  expect(job.scheduledStart).toBeTruthy();
  return job as { site: { opensAt: string; closesAt: string | null }; scheduledStart: string };
}
const SEC = 1000;
const close = (iso: string, expectedMs: number) => expect(Math.abs(Date.parse(iso) - expectedMs)).toBeLessThan(5 * 60 * SEC);

for (const [label, who, email] of [
  ["STAFF", () => staff, "bea"],
  ["SUBCONTRACTOR", () => sub, "dindo"],
] as const) {
  test.describe(`${label}, assigned to the job`, () => {
    test(`starts in 25 hours: the job is listed, the address is not (opens 24 h before: ${email})`, async () => {
      const crew = who();
      const startsAt = inHours(25);
      const { jobId } = await bookJob(api, manager, customerId, crew.userId, startsAt, tag());
      const job = await expectHidden(crew, jobId);
      close(job.site.opensAt, startsAt.getTime() - 24 * 3_600_000);
      expect(job.site.closesAt).toBeNull();
      // The list is a 200 too, with the same job and no address.
      const from = new Date(startsAt.getTime() - 3_600_000).toISOString();
      const list = await crew.get(`/crew/jobs?from=${encodeURIComponent(from)}&to=${encodeURIComponent(new Date(startsAt.getTime() + 3_600_000).toISOString())}`);
      expect(list.status(), await body(list)).toBe(200);
      expect((await list.json()).find((j: { id: string }) => j.id === jobId)).toMatchObject({ address: null, site: { visible: false } });
      // A manager always sees it.
      const m = await (await manager.get(`/jobs/${jobId}`)).json();
      expect(m.address).toMatchObject({ postcode: "1001", ...ADDRESS_LINES });
    });

    test("starts in 7 days: hidden", async () => {
      const { jobId } = await bookJob(api, manager, customerId, who().userId, inHours(24 * 7), tag());
      await expectHidden(who(), jobId);
    });

    test("starts in 23 h 55 m: shown (the window opened five minutes ago)", async () => {
      const { jobId } = await bookJob(api, manager, customerId, who().userId, new Date(Date.now() + (23 * 60 + 55) * 60_000), tag());
      await expectShown(who(), jobId);
    });

    test("was due 10 days ago and never closed: still shown (stale open job, by design)", async () => {
      const { jobId } = await bookJob(api, manager, customerId, who().userId, inHours(48), tag());
      await expectHidden(who(), jobId);
      await ownerUpdateJob(jobId, `"scheduledStart" = now() - interval '10 days', "scheduledEnd" = now() - interval '10 days' + interval '2 hours'`);
      await expectShown(who(), jobId);
    });

    test("done 1 h ago and 47 h 55 m ago: shown; done 48 h 05 m ago: hidden (closesAt reported); reopened: shown again", async () => {
      const crew = who();
      const { jobId } = await bookJob(api, manager, customerId, crew.userId, inHours(2), tag());
      await expectShown(crew, jobId);
      await finishJob(crew, jobId);
      const justDone = await expectShown(crew, jobId);
      expect(justDone.status).toBe("DONE");
      expect(justDone.site.closesAt).not.toBeNull();

      const doneAgo = (minutes: number, extraDays = 0) =>
        ownerUpdateJob(jobId, `"scheduledStart" = now() - interval '${minutes + 180} minutes' - interval '${extraDays} days', "scheduledEnd" = now() - interval '${minutes + 60} minutes' - interval '${extraDays} days', "startedAt" = now() - interval '${minutes + 150} minutes' - interval '${extraDays} days', "completedAt" = now() - interval '${minutes} minutes' - interval '${extraDays} days'`);
      await doneAgo(60);
      await expectShown(crew, jobId);
      await doneAgo(47 * 60 + 55);
      await expectShown(crew, jobId);
      await doneAgo(48 * 60 + 5);
      const gone = await expectHidden(crew, jobId);
      expect(gone.site.closesAt).not.toBeNull();
      // The manager still sees it, and the crew person's view is intact (status, finish time).
      expect((await (await manager.get(`/jobs/${jobId}`)).json()).address).toMatchObject({ postcode: "1001" });
      // Reopened by a manager: open again, so shown again. A reopen is checked against the crew person's calendar like any booking, so the finished job
      // goes to its own far-away day first (a rerun on one database would otherwise find an earlier run's job in the same slot).
      await doneAgo(48 * 60 + 5, randomInt(30, 300));
      // The far-away day can be off shift for the crew person (409 schedule_conflict, overrideAllowed): a manager reopens it with a reason.
      const plain = await manager.post(`/jobs/${jobId}/reopen`, { reason: "Qa: window test reopens the job" });
      let reopened = plain;
      if (plain.status() === 409) {
        expect((await plain.json()).code).toBe("schedule_conflict");
        reopened = await manager.post(`/jobs/${jobId}/reopen`, { reason: "Qa: window test reopens the job", override: { reason: "Qa: far-away test day, off shift" } });
      }
      expect(reopened.status(), await body(reopened)).toBe(200);
      const back = await expectShown(crew, jobId);
      expect(back.site.closesAt).toBeNull();
    });

    test("cancelled just now (10 h away): shown for 48 h, then hidden; cancelled when 5 days away: never shown", async () => {
      const crew = who();
      const near = await bookJob(api, manager, customerId, crew.userId, inHours(10), tag());
      await expectShown(crew, near.jobId);
      expect((await manager.post(`/jobs/${near.jobId}/cancel`, { reason: "Qa: customer cancelled" })).status()).toBe(200);
      const cancelled = await expectShown(crew, near.jobId);
      expect(cancelled.status).toBe("CANCELLED");
      await ownerUpdateJob(near.jobId, `"cancelledAt" = now() - interval '48 hours 5 minutes'`);
      await expectHidden(crew, near.jobId);

      const far = await bookJob(api, manager, customerId, crew.userId, inHours(24 * 5), tag());
      expect((await manager.post(`/jobs/${far.jobId}/cancel`, { reason: "Qa: customer cancelled early" })).status()).toBe(200);
      await expectHidden(crew, far.jobId);
    });
  });
}

test.describe("who else", () => {
  test("a colleague who is not on the job gets 404, and so does the other role; hidden is not the same as missing", async () => {
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, inHours(2), tag());
    expect((await staff2.get(`/crew/jobs/${jobId}`)).status()).toBe(404);
    expect((await sub.get(`/crew/jobs/${jobId}`)).status()).toBe(404);
    expect((await staff.get(`/crew/jobs/${jobId}`)).status()).toBe(200);
  });

  test("taken off the job: 404, no job and no address", async () => {
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, inHours(2), tag());
    await expectShown(staff, jobId);
    const removed = await manager.del(`/jobs/${jobId}/assignments/${staff.userId}`);
    expect([200, 204], await body(removed)).toContain(removed.status());
    expect((await staff.get(`/crew/jobs/${jobId}`)).status()).toBe(404);
  });

  test("the manager of another city gets 404; the manager of the city sees the address in every state", async () => {
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, inHours(100), tag());
    expect((await managerB.get(`/jobs/${jobId}`)).status()).toBe(404);
    expect((await manager.get(`/jobs/${jobId}`)).status()).toBe(200);
    expect((await (await manager.get(`/jobs/${jobId}`)).json()).address).toMatchObject({ contactName: ADDRESS_LINES.contactName });
  });

  test("two jobs at one address: one expired and one open: the address shows through the open one", async () => {
    const first = await bookJob(api, manager, customerId, staff.userId, inHours(2), tag());
    const addressId = (await (await manager.get(`/jobs/${first.jobId}`)).json()).address.id as string;
    await finishJob(staff, first.jobId);
    await ownerUpdateJob(first.jobId, `"scheduledStart" = now() - interval '60 hours', "scheduledEnd" = now() - interval '58 hours', "startedAt" = now() - interval '59 hours', "completedAt" = now() - interval '58 hours'`);
    await expectHidden(staff, first.jobId);

    const second = await bookJob(api, manager, customerId, staff.userId, inHours(3), { addressId });
    await expectShown(staff, second.jobId);
  });

  test("a crew list that starts more than 7 days back is refused (422), not silently trimmed", async () => {
    const from = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const to = new Date(Date.now() - 19 * 86_400_000).toISOString();
    expect((await staff.get(`/crew/jobs?from=${from}&to=${to}`)).status()).toBe(422);
  });
});
