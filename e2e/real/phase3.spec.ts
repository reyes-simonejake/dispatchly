/**
 * Phase 3 against the REAL API (SPEC demo steps 4 to 6): a quote the customer accepts, booked, moved on the calendar, started and
 * finished by the cleaner; a double booking refused (409) and overridden with a reason that is saved; DONE blocked until the required
 * checklist is ticked; photo limits; and who must NOT see pricing, billing or other crews. One story, in order, over HTTP.
 * Screens are covered by the mock project (tests/phase3.spec.ts); the one screen test here needs the Phase 3 web UI (PR #62).
 */
import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type APIRequestContext, expect, request as playwrightRequest, test } from "@playwright/test";
import { API_URL, apiToken, bearer, CITY, SERVICE, STAFF_A, USERS } from "../fixtures/real";

test.describe.configure({ mode: "serial" });

const PHASE3_UI = existsSync(fileURLToPath(new URL("../../apps/web/src/components/crew/crew-job-page.tsx", import.meta.url)));

/** A working day far in the future and unique per run, so reruns on one database never clash with earlier runs or the seed. */
const day = (() => {
  for (;;) {
    const d = new Date(Date.UTC(2031 + randomInt(0, 6), randomInt(0, 12), randomInt(1, 28)));
    if ([2, 3, 4].includes(d.getUTCDay())) return d; // Tue to Thu: every seeded cleaner works those days
  }
})();
const at = (hourUtc: number) => new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hourUtc)).toISOString();
const SLOT = { startsAt: at(2), endsAt: at(4) }; // 10:00 to 12:00 in Manila
const LATER = { startsAt: at(5), endsAt: at(7) }; // 13:00 to 15:00

let api: APIRequestContext;
const tokens: Record<string, string> = {};
let staffId = "";
let customerId = "";
let quote: { id: string; publicToken: string };
let jobId = "";
let secondJobId = "";

const get = (who: string, path: string) => api.get(`${API_URL}${path}`, { headers: bearer(tokens[who]!) });
const post = (who: string, path: string, data: object = {}) => api.post(`${API_URL}${path}`, { headers: bearer(tokens[who]!), data });
const text = async (r: { text(): Promise<string> }) => r.text();

async function sentQuote(): Promise<{ id: string; publicToken: string; totalMinor: number }> {
  const created = await post("managerA", "/quotes", { cityId: CITY.santaAurelia, customerId, lines: [{ description: "Qa deep clean, 2 bedrooms", unitPriceMinor: 250_000, qty: 2 }] });
  expect(created.status(), await text(created)).toBe(201);
  const q = await created.json();
  const sent = await post("managerA", `/quotes/${q.id}/send`);
  expect(sent.status(), await text(sent)).toBe(200);
  return (await sent.json()) as { id: string; publicToken: string; totalMinor: number };
}

async function accept(token: string) {
  const r = await api.post(`${API_URL}/public/quotes/${token}/accept`, { data: { name: "Teresa Villanueva" } });
  expect(r.status(), await text(r)).toBe(200);
}

test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  tokens.managerA = await apiToken(api, USERS.managerA);
  tokens.managerB = await apiToken(api, USERS.managerB);
  tokens.sub = await apiToken(api, USERS.subcontractor);
  const staffLogin = await api.post(`${API_URL}/auth/login`, { data: { email: STAFF_A["Bea Guevarra"], password: process.env.SEED_PASSWORD ?? "demo-password", companySlug: "lumbayan-demo" } });
  expect(staffLogin.status()).toBe(200);
  const body = await staffLogin.json();
  tokens.staff = body.accessToken;
  staffId = body.session.user.id;
  const list = await get("managerA", `/customers?cityId=${CITY.santaAurelia}&pageSize=5`);
  expect(list.status(), await text(list)).toBe(200);
  customerId = (await list.json()).items[0].id;
});
test.afterAll(async () => {
  await api.dispose();
});

test("a quote is sent with 12% VAT worked out by the server, and the public page shows no contact details", async () => {
  quote = await sentQuote();
  const detail = await (await get("managerA", `/quotes/${quote.id}`)).json();
  expect(detail.subtotalMinor).toBe(500_000);
  expect(detail.taxMinor).toBe(60_000);
  expect(detail.totalMinor).toBe(560_000);
  const page = await api.get(`${API_URL}/public/quotes/${quote.publicToken}`);
  expect(page.status()).toBe(200);
  const raw = await text(page);
  expect(raw).not.toMatch(/@|\b09\d{2}[\s-]?\d{3}[\s-]?\d{4}\b/);
  expect(raw).not.toContain(customerId);
});

test("the customer accepts by typing a name, and the answer is final", async () => {
  await accept(quote.publicToken);
  expect((await (await api.get(`${API_URL}/public/quotes/${quote.publicToken}`)).json()).status).toBe("ACCEPTED");
  const decline = await api.post(`${API_URL}/public/quotes/${quote.publicToken}/decline`, { data: {} });
  expect(decline.status()).toBe(409);
});

test("the accepted quote is booked: job SCHEDULED, checklist copied, crew assigned", async () => {
  const r = await post("managerA", "/bookings", { quoteId: quote.id, address: { line1: "12 Narra Avenue", postcode: "1001" }, serviceId: SERVICE.deepClean, ...SLOT, crewUserIds: [staffId], allowOutsideArea: true });
  expect(r.status(), await text(r)).toBe(201);
  const body = await r.json();
  jobId = body.job.id;
  expect(body.job.status).toBe("SCHEDULED");
  expect(body.job.checklist.length).toBeGreaterThan(0);
  expect(body.job.checklist.some((c: { required: boolean }) => c.required)).toBe(true);
  expect(body.job.assignees.map((a: { userId: string }) => a.userId)).toEqual([staffId]);
});

test("a manager moves the job on the calendar (reschedule), and it keeps its crew", async () => {
  const r = await post("managerA", `/jobs/${jobId}/reschedule`, LATER);
  expect(r.status(), await text(r)).toBe(200);
  const detail = await (await get("managerA", `/jobs/${jobId}`)).json();
  expect(new Date(detail.scheduledStart).toISOString()).toBe(LATER.startsAt);
  expect(detail.assignees.map((a: { userId: string }) => a.userId)).toEqual([staffId]);
});

test("a double booking is refused with a 409 that names who is busy; a short or missing reason is not enough; a real reason books and is saved", async () => {
  const second = await sentQuote();
  await accept(second.publicToken);
  const body = { quoteId: second.id, address: { line1: "7 Mabini Street", postcode: "1001" }, serviceId: SERVICE.deepClean, startsAt: at(5), endsAt: at(7), crewUserIds: [staffId], allowOutsideArea: true };
  const clash = await post("managerA", "/bookings", body);
  expect(clash.status()).toBe(409);
  const problem = await clash.json();
  expect(problem).toMatchObject({ code: "schedule_conflict", overrideAllowed: true });
  expect(problem.conflicts[0]).toMatchObject({ userId: staffId, kind: "DOUBLE_BOOKED" });

  expect((await post("managerA", "/bookings", { ...body, override: { reason: "no" } })).status()).toBe(400);

  const REASON = `Customer insists on the same afternoon, crew agreed ${randomInt(1000, 9999)}`;
  const ok = await post("managerA", "/bookings", { ...body, override: { reason: REASON } });
  expect(ok.status(), await text(ok)).toBe(201);
  secondJobId = (await ok.json()).job.id;
  const detail = await (await get("managerA", `/jobs/${secondJobId}`)).json();
  expect(detail.overrides).toEqual([expect.objectContaining({ userId: staffId, reason: REASON })]);
  expect(detail.overrides[0].actorName).toBeTruthy();
});

test("a cleaner cannot book over a clash or override anything", async () => {
  const q = await sentQuote();
  await accept(q.publicToken);
  const r = await post("staff", "/bookings", { quoteId: q.id, address: { line1: "1 Qa Road", postcode: "1001" }, serviceId: SERVICE.deepClean, ...SLOT, crewUserIds: [staffId], override: { reason: "I decide myself" } });
  expect(r.status()).toBe(403);
  const resched = await post("staff", `/jobs/${jobId}/reschedule`, { ...LATER, override: { reason: "I decide myself" } });
  expect(resched.status()).toBe(403);
});

test("DONE is blocked until the required checklist is ticked, then the cleaner finishes and the database stamps the time", async () => {
  expect((await post("staff", `/crew/jobs/${jobId}/finish`)).status()).toBe(409); // not started
  const start = await post("staff", `/crew/jobs/${jobId}/start`);
  expect(start.status(), await text(start)).toBe(200);
  const blocked = await post("staff", `/crew/jobs/${jobId}/finish`);
  expect(blocked.status()).toBe(409);
  expect((await blocked.json()).code).toBe("job_checklist_incomplete");
  // a manager cannot push it to DONE past the gate either
  const managerSkip = await post("managerA", `/jobs/${jobId}/transition`, { to: "DONE" });
  expect(managerSkip.status()).toBe(409);

  const detail = await (await get("staff", `/crew/jobs/${jobId}`)).json();
  for (const item of detail.checklist.filter((i: { required: boolean }) => i.required)) {
    const t = await api.patch(`${API_URL}/crew/jobs/${jobId}/checklist/${item.id}`, { headers: bearer(tokens.staff!), data: { done: true } });
    expect(t.status(), await text(t)).toBe(200);
  }
  const done = await post("staff", `/crew/jobs/${jobId}/finish`);
  expect(done.status(), await text(done)).toBe(200);
  const finished = await (await get("managerA", `/jobs/${jobId}`)).json();
  expect(finished.status).toBe("DONE");
  expect(finished.completedAt).toBeTruthy();
  expect(finished.onSiteMinutes).not.toBeNull();
});

test.describe("photo limits", () => {
  test("a type that is not a photo, a file over 10 MB and a client-chosen key are refused before anything is stored", async () => {
    expect((await post("staff", `/jobs/${secondJobId}/photos`, { kind: "BEFORE", mimeType: "image/svg+xml", sizeBytes: 100 })).status()).toBe(400);
    expect((await post("staff", `/jobs/${secondJobId}/photos`, { kind: "BEFORE", mimeType: "application/pdf", sizeBytes: 100 })).status()).toBe(400);
    expect((await post("staff", `/jobs/${secondJobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: 10 * 1024 * 1024 + 1 })).status()).toBe(400);
    expect((await post("staff", `/jobs/${secondJobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: 0 })).status()).toBe(400);
    expect((await post("staff", `/jobs/${secondJobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: 10, storageKey: "jobs/x/y.png" })).status()).toBe(400);
  });
  test("a real PNG goes up, is confirmed and is served as an image to a manager only", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const t = await post("staff", `/jobs/${secondJobId}/photos`, { kind: "BEFORE", mimeType: "image/png", sizeBytes: png.length });
    expect(t.status(), await text(t)).toBe(201);
    const ticket = await t.json();
    const put = await api.put(new URL(ticket.upload.url, API_URL).toString(), { headers: { "content-type": "image/png" }, data: png });
    expect(put.status()).toBe(204);
    expect((await post("staff", `/jobs/${secondJobId}/photos/${ticket.photo.id}/confirm`)).status()).toBe(200);
    const link = await get("managerA", `/jobs/${secondJobId}/photos/${ticket.photo.id}/url`);
    expect(link.status()).toBe(200);
    const bytes = await api.get(new URL((await link.json()).url, API_URL).toString());
    expect(bytes.headers()["content-type"]).toBe("image/png");
    expect((await get("managerB", `/jobs/${secondJobId}/photos/${ticket.photo.id}/url`)).status()).toBe(404);
    expect((await get("sub", `/jobs/${secondJobId}/photos/${ticket.photo.id}/url`)).status()).toBe(404);
  });
});

test.describe("who must not see pricing, billing, other crews or other cities", () => {
  test("the crew view has no price, customer, payout or other crew (checked on the serialised body)", async () => {
    const raw = (await text(await get("staff", `/crew/jobs/${jobId}`))) + (await text(await get("staff", "/crew/jobs?from=" + new Date(Date.parse(LATER.startsAt) - 86_400_000).toISOString() + "&to=" + new Date(Date.parse(LATER.startsAt) + 86_400_000).toISOString())));
    for (const leak of ["unitPriceMinor", "totalMinor", "subtotalMinor", "taxMinor", "depositMinor", "payout", "payRate", "commission", "invoice", "quoteId", "customerId", "customerName", "phone", "email", "assignees", "Teresa"]) {
      expect(raw, leak).not.toContain(leak);
    }
  });
  test("the cleaner cannot use the manager job list or the schedule, and never sees another person's quote or invoice", async () => {
    for (const path of ["/jobs", "/schedule/crew-suggestions"]) {
      const r = await get("staff", path);
      expect([403, 404, 422], `${path} answered ${r.status()}`).toContain(r.status());
    }
    // STAFF may list quotes only for their own leads (SEC-17 scope): the manager's quote above is not one of them.
    const quotes = await get("staff", "/quotes");
    if (quotes.status() === 200) expect(await text(quotes)).not.toContain(quote.id);
    else expect([403, 404]).toContain(quotes.status());
    expect([403, 404]).toContain((await get("staff", `/quotes/${quote.id}`)).status());
    const invoices = await get("staff", "/invoices");
    if (invoices.status() === 200) expect(await text(invoices)).not.toContain(customerId);
    expect((await get("staff", `/jobs/${secondJobId}`)).status()).toBe(403);
    expect((await get("staff", `/crew/jobs/${secondJobId}`)).status()).toBe(200); // he IS on the second job (override): same crew view, no price
  });
  test("the partner team (subcontractor) gets 403 on money and manager routes and sees no job that is not theirs", async () => {
    for (const path of ["/jobs", "/quotes", "/invoices", `/jobs/${jobId}`, `/quotes/${quote.id}`, "/schedule/crew-suggestions"]) {
      const r = await get("sub", path);
      expect([403, 404], `${path} answered ${r.status()}`).toContain(r.status());
    }
    expect((await get("sub", `/crew/jobs/${jobId}`)).status()).toBe(404);
    expect((await post("sub", `/crew/jobs/${jobId}/start`)).status()).toBe(404);
  });
  test("the manager of another city gets 404 on this city's quote, job, booking and photos", async () => {
    expect((await get("managerB", `/quotes/${quote.id}`)).status()).toBe(404);
    expect((await get("managerB", `/jobs/${jobId}`)).status()).toBe(404);
    expect((await post("managerB", `/jobs/${jobId}/cancel`, { reason: "not mine to cancel" })).status()).toBe(404);
    expect((await post("managerB", "/bookings", { quoteId: quote.id, address: { line1: "x", postcode: "1" }, serviceId: SERVICE.deepClean, ...SLOT })).status()).toBe(404);
    const list = await (await get("managerB", "/jobs")).json();
    expect(JSON.stringify(list)).not.toContain(jobId);
  });
  test("a body with an extra field is refused (no mass assignment)", async () => {
    expect((await post("managerA", "/quotes", { cityId: CITY.santaAurelia, customerId, lines: [{ description: "x", unitPriceMinor: 100, qty: 1 }], totalMinor: 1 })).status()).toBe(400);
    expect((await api.put(`${API_URL}/crew/jobs/${secondJobId}/notes`, { headers: bearer(tokens.staff!), data: { notes: "ok", status: "PAID" } })).status()).toBe(400);
  });
});

test.describe("on screen (needs the Phase 3 web UI, PR #62)", () => {
  test.skip(!PHASE3_UI, "needs the Phase 3 web UI (PR #62: apps/web/src/components/crew/crew-job-page.tsx is not on this checkout)");
  test("the cleaner opens the job on a phone, and sees no price", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 360, height: 740 }, extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
    const page = await context.newPage();
    await page.goto(`/today/${secondJobId}`);
    await page.getByLabel("Email").fill(STAFF_A["Bea Guevarra"]!);
    await page.getByLabel("Password").fill(process.env.SEED_PASSWORD ?? "demo-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(/₱|PHP|VAT|invoice/i);
    await context.close();
  });
});
