/**
 * The manager's screens against the REAL API, with the mouse: a pointer drag on the calendar (move, clash, "Choose another time", override with
 * a reason), a pointer drag on the jobs board, and the booking sheet (a full booking, and the regression for the sheet being wiped when the
 * job list finishes loading, PR #72). Each test makes its own data through the API on its own far-away day.
 *
 * Pointer drags: the calendar uses plain window pointer events and the board uses dnd-kit's PointerSensor (a 6 px activation distance), so the
 * mouse is moved in several steps. Both worked 3 of 3 times in a row here; if one ever flakes it is the drag, not the app: look at the trace.
 */
import { randomInt } from "node:crypto";
import { expect, request as playwrightRequest, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { API_URL, newContext, signIn, STAFF_A, USERS } from "../fixtures/real";
import { acceptedQuote, body, bookJob, type Caller, closeOwner, firstCustomerId, inHours, signInAs } from "../fixtures/jobs";

test.describe.configure({ mode: "serial" });

let api: APIRequestContext;
let manager: Caller;
let staff: Caller;
let customerId = "";

test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  manager = await signInAs(api, USERS.managerA);
  staff = await signInAs(api, STAFF_A["Bea Guevarra"]!);
  customerId = await firstCustomerId(manager);
});
test.afterAll(async () => {
  await closeOwner();
  await api.dispose();
});

const MANILA = "Asia/Manila";
const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: MANILA, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** A working day (Tue to Thu) far ahead and unique per call: `offset` days from today in Manila, and the UTC instant of `hour`:00 Manila on it. */
function farDay(): { offset: number; at: (hourManila: number) => Date; date: string } {
  for (;;) {
    const offset = randomInt(60, 700);
    const target = new Date(Date.now() + offset * 86_400_000);
    const [y, m, d] = ymd(target).split("-").map(Number) as [number, number, number];
    if ([2, 3, 4].includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay())) return { offset, date: ymd(target), at: (h) => new Date(Date.UTC(y, m - 1, d, h - 8)) };
  }
}

/** A real mouse drag: press in the middle of `from`, move in steps by (dx, dy) pixels, release. */
async function drag(page: Page, from: Locator, dx: number, dy = 0) {
  const box = (await from.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 8 });
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

/**
 * Waits until a block that may be sliding has come to rest: it has no running CSS transition or animation (the blocks animate `left`, `top`
 * and `width` when a refused move is rolled back, a two-lane row shrinks to one, or the list is refetched), and its box is the same on two
 * animation frames in a row. The box check alone is not enough on a slow runner: right after a re-render the transition has not started yet,
 * so two frames can show the same START position (CI run 50014517142: the block was grabbed at its old, dragged place and lane, and the
 * drag moved nothing). `getAnimations()` makes the browser apply the pending style change first, so it sees a transition that is about to run.
 */
async function settled(page: Page, el: Locator) {
  await expect(async () => {
    expect(await el.evaluate((node) => node.getAnimations().length), "a transition is still running").toBe(0);
    const a = await el.boundingBox();
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const b = await el.boundingBox();
    expect(a).not.toBeNull();
    expect(b).toEqual(a);
  }).toPass({ timeout: 10_000 });
}

/** Waits until `el` rests where `rest` says (within 2 px): the same place and lane it had before the refused move was tried. */
async function restsAt(page: Page, el: Locator, rest: { x: number; y: number }) {
  await settled(page, el);
  await expect
    .poll(async () => {
      const box = (await el.boundingBox())!;
      return { dx: Math.abs(box.x - rest.x) < 2, dy: Math.abs(box.y - rest.y) < 2 };
    }, { message: "the block is back where it was before the refused move (same place, same lane)" })
    .toEqual({ dx: true, dy: true });
}

const startOf = async (jobId: string) => new Date((await (await manager.get(`/jobs/${jobId}`)).json()).scheduledStart).toISOString();

test.describe("calendar, with the mouse", () => {
  test("drag a block one hour later: it is saved, and a drag into a clash names who is busy; 'Choose another time' keeps it; 'Book anyway' needs a reason and saves it", async ({ browser }) => {
    const day = farDay();
    const morning = await bookJob(api, manager, customerId, staff.userId, day.at(10), `${randomInt(100, 999)} Qa Calendar Road`);
    const afternoon = await bookJob(api, manager, customerId, staff.userId, day.at(14), `${randomInt(100, 999)} Qa Calendar Lane`);
    const context = await newContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await signIn(page, USERS.managerA, `/calendar?day=${day.offset}`);

    const rows = page.getByRole("region", { name: /Jobs by cleaner/ });
    const block = (time: RegExp) => rows.getByRole("link", { name: time });
    const afternoonBlock = block(/2:00 PM – 4:00 PM/);
    await expect(afternoonBlock).toBeVisible();
    // A 2 hour block: its width is 2/13 of the day track, so one hour is half a block (plus the 4 px margin).
    const hour = ((await afternoonBlock.boundingBox())!.width + 4) / 2;

    // 1. One hour later, no clash: saved.
    await settled(page, afternoonBlock);
    const [moved] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/jobs/${afternoon.jobId}/reschedule`) && r.request().method() === "POST"),
      drag(page, afternoonBlock, hour),
    ]);
    expect(moved.status()).toBe(200);
    expect(await startOf(afternoon.jobId)).toBe(day.at(15).toISOString());
    await expect(block(/3:00 PM – 5:00 PM/)).toBeVisible();

    // 2. Four hours earlier lands on the morning job: 409 and the clash dialog. The block rests at 3 PM first: note where, to check it comes back.
    await settled(page, block(/3:00 PM – 5:00 PM/));
    const rest = (await block(/3:00 PM – 5:00 PM/).boundingBox())!;
    const [clash] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/jobs/${afternoon.jobId}/reschedule`) && r.request().method() === "POST"),
      drag(page, block(/3:00 PM – 5:00 PM/), -4 * hour),
    ]);
    expect(clash.status()).toBe(409);
    const dialog = page.getByTestId("conflict-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Bea Guevarra");
    await expect(dialog.getByRole("list", { name: "Who is not free" })).toBeVisible();
    await dialog.getByRole("button", { name: "Choose another time" }).click();
    await expect(dialog).toBeHidden();
    expect(await startOf(afternoon.jobId)).toBe(day.at(15).toISOString()); // unchanged in the database
    await expect(block(/3:00 PM – 5:00 PM/)).toBeVisible(); // and back where it was on screen

    // 3. The same drag, then 'Book anyway' with a reason: refused when too short, saved when real, and the reason is kept on the job.
    // The block slides back (and drops from the second lane to the first) when the move is cancelled: wait for it to rest, in its old place.
    await restsAt(page, block(/3:00 PM – 5:00 PM/), rest);
    await drag(page, block(/3:00 PM – 5:00 PM/), -4 * hour);
    await expect(dialog).toBeVisible();
    const why = dialog.getByLabel("Why are you booking it anyway?");
    await why.fill("no");
    await dialog.getByRole("button", { name: "Book anyway" }).click();
    await expect(dialog).toBeVisible();
    expect(await startOf(afternoon.jobId)).toBe(day.at(15).toISOString());
    const REASON = `Customer can only do the morning, crew agreed ${randomInt(1000, 9999)}`;
    await why.fill(REASON);
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/jobs/${afternoon.jobId}/reschedule`) && r.request().method() === "POST" && r.status() === 200),
      dialog.getByRole("button", { name: "Book anyway" }).click(),
    ]);
    await expect(dialog).toBeHidden();
    expect(await startOf(afternoon.jobId)).toBe(day.at(11).toISOString());
    const detail = await (await manager.get(`/jobs/${afternoon.jobId}`)).json();
    expect(detail.overrides).toEqual([expect.objectContaining({ reason: REASON })]);
    void morning;
    await context.close();
  });
});

test.describe("jobs board, with the mouse", () => {
  test("drag a booked job into Cleaning now: it starts, and the database agrees", async ({ browser }) => {
    const { jobId } = await bookJob(api, manager, customerId, staff.userId, inHours(24 * randomInt(3, 12) + randomInt(0, 10)), `${randomInt(100, 999)} Qa Board Road`);
    const reference = (await (await manager.get(`/jobs/${jobId}`)).json()).reference as string;
    const context = await newContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await signIn(page, USERS.managerA, `/jobs?view=board&q=${encodeURIComponent(reference)}`);
    const card = page.getByRole("main").getByRole("button", { name: /Booked\.$/ });
    await expect(card).toHaveCount(1);
    const target = page.getByRole("heading", { level: 2, name: /^Cleaning now/ });
    const from = (await card.boundingBox())!;
    const to = (await target.boundingBox())!;
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/jobs/${jobId}/transition`) && r.request().method() === "POST"),
      drag(page, card, to.x + to.width / 2 - (from.x + from.width / 2), to.y + 80 - (from.y + from.height / 2)),
    ]);
    expect(response.status()).toBe(200);
    await expect(page.getByRole("main").getByRole("button", { name: /Cleaning now\.$/ })).toHaveCount(1);
    expect((await (await manager.get(`/jobs/${jobId}`)).json()).status).toBe("IN_PROGRESS");
    await context.close();
  });
});

test.describe("the booking sheet", () => {
  async function pick(page: Page, field: Locator, option: string | RegExp) {
    await expect(async () => {
      await field.click();
      await page.getByRole("option", { name: option }).first().click({ timeout: 2_000 });
      await expect(field).not.toHaveText(/^Choose/, { timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
  }

  test("REGRESSION (#72): what is typed in the sheet survives the job list finishing loading underneath it", async ({ browser }) => {
    const quote = await acceptedQuote(api, manager, customerId);
    void quote;
    const context = await newContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    // Hold the job list (not the quotes, not anything else) so the sheet is filled in while the page behind it is still loading.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      (url) => url.origin === API_URL && url.pathname === "/jobs",
      async (route) => {
        await held;
        await route.continue();
      },
    );
    await signIn(page, USERS.managerA, "/jobs?new=1");
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("combobox", { name: "Accepted quote" })).toBeVisible();
    await sheet.getByLabel("Street address").fill("14 Typed-Before-Load Street");
    await sheet.getByLabel("Postcode").fill("1001");
    await sheet.getByLabel("Getting in (optional)").fill("Ring twice");
    await sheet.getByLabel("Date").fill("2031-03-04");
    await pick(page, sheet.getByRole("combobox", { name: "Type of cleaning" }), /./);
    await expect(page.getByRole("main").getByRole("row")).toHaveCount(0); // the list is still loading

    release();
    await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible(); // the list is there now
    await expect(sheet.getByLabel("Street address")).toHaveValue("14 Typed-Before-Load Street");
    await expect(sheet.getByLabel("Postcode")).toHaveValue("1001");
    await expect(sheet.getByLabel("Getting in (optional)")).toHaveValue("Ring twice");
    await expect(sheet.getByLabel("Date")).toHaveValue("2031-03-04");
    await expect(sheet.getByRole("combobox", { name: "Type of cleaning" })).not.toHaveText(/^Choose/);
    await context.close();
  });

  test("book an accepted quote from the sheet: the job exists with the typed address and time", async ({ browser }) => {
    const { offset, date } = farDay();
    void offset;
    const line1 = `${randomInt(100, 999)} Qa Sheet Road`;
    await acceptedQuote(api, manager, customerId, 123_400);
    const context = await newContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await signIn(page, USERS.managerA, "/jobs?new=1");
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("combobox", { name: "Accepted quote" })).toBeVisible();
    await pick(page, sheet.getByRole("combobox", { name: "Accepted quote" }), /1,382\.08/); // 1,234.00 + 12% VAT, worked out by the server
    await expect(sheet.getByTestId("quote-money")).toContainText(/Total ₱1,382\.08/);
    await pick(page, sheet.getByRole("combobox", { name: "Type of cleaning" }), /./);
    // A customer with saved addresses is offered the newest one first; the street fields only show after "A new address" is chosen.
    const where = sheet.getByRole("combobox", { name: "Where" });
    if (await where.isVisible()) await pick(page, where, "A new address");
    await sheet.getByLabel("Street address").fill(line1);
    await sheet.getByLabel("Postcode").fill("1001");
    await sheet.getByLabel("Date").fill(date);
    await sheet.getByLabel("Start").fill("10:00");
    await sheet.getByLabel("End").fill("12:00");
    const [created] = await Promise.all([
      page.waitForResponse((r) => r.url() === `${API_URL}/bookings` && r.request().method() === "POST" && r.status() !== 409),
      sheet.getByRole("button", { name: "Book job" }).click(),
    ]);
    // A postcode outside the covered area asks first; "Book it anyway" repeats it on purpose.
    let status = created.status();
    if (status === 422) {
      const outside = sheet.getByTestId("outside-area");
      await expect(outside).toBeVisible();
      const [again] = await Promise.all([page.waitForResponse((r) => r.url() === `${API_URL}/bookings` && r.request().method() === "POST"), outside.getByRole("button", { name: "Book it anyway" }).click()]);
      status = again.status();
    }
    expect(status).toBe(201);
    await expect(page.getByText(/booked for/)).toBeVisible();
    await expect(sheet).toBeHidden();
    const list = await manager.get(`/jobs?from=${encodeURIComponent(new Date(`${date}T00:00:00+08:00`).toISOString())}&to=${encodeURIComponent(new Date(`${date}T23:59:00+08:00`).toISOString())}&pageSize=100`);
    const jobs = ((await list.json()).items ?? []) as Array<{ addressLine: string; scheduledStart: string }>;
    const job = jobs.find((j) => j.addressLine.includes(line1));
    expect(job, `the booked job at ${line1} is in the list: ${await body(list)}`.slice(0, 300)).toBeTruthy();
    expect(job!.scheduledStart).toBe(new Date(`${date}T10:00:00+08:00`).toISOString());
    await context.close();
  });
});
