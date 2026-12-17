/**
 * SPEC demo steps 1 to 3 against the real API: ad click, booking form, routed inquiry, reassign, first contact,
 * customer record, merge, and who must NOT see it. One story, in order, sharing the visitor and the lead.
 */
import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { API_URL, apiToken, bearer, CITY, newContext, onAddress, SERVICE, signIn, STAFF_A, USERS, visitor, WIDGET_KEY } from "../fixtures/real";

test.describe.configure({ mode: "serial" });

const lead = visitor("Quinn");
const REASON = `asked for a named cleaner ${lead.gclid}`;
let managerContext: BrowserContext;
let manager: Page;
let leadId = "";
let customerId = "";
let owner = "";
let previousOwner = "";

/** The seeded city manager of Santa Aurelia (USERS.managerA): the one who hands over and marks first contact here. */
const MANAGER_A_NAME = "Gina Fajardo";

const drawer = (page: Page) => page.getByRole("dialog").last();

async function seriousViolations(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`);
}

test.beforeAll(async ({ browser }) => {
  managerContext = await newContext(browser, { reducedMotion: "reduce" });
  manager = await managerContext.newPage();
});

test.afterAll(async () => {
  await managerContext.close();
});

test("the sign-in screen and the empty-handed inbox are reachable and accessible", async () => {
  await manager.goto("/leads");
  await expect(manager.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await seriousViolations(manager)).toEqual([]);
  await signIn(manager, USERS.managerA);
  await expect(manager.getByRole("heading", { level: 1, name: "Inquiries" })).toBeVisible();
  await expect(manager.getByRole("main").getByRole("row").nth(2)).toBeVisible();
  expect(await seriousViolations(manager)).toEqual([]);
});

test("a visitor books from an ad, and utm and gclid are sent", async ({ browser }) => {
  const context = await newContext(browser, { userAgent: lead.userAgent });
  const page = await context.newPage();
  await page.goto(`/book?utm_source=google&utm_medium=cpc&utm_campaign=${lead.campaign}&gclid=${lead.gclid}`);
  await page.getByRole("combobox", { name: "Type of cleaning" }).click();
  await page.getByRole("option", { name: "Deep Clean" }).click();
  await page.getByRole("combobox", { name: "City" }).click();
  await page.getByRole("option", { name: "Santa Aurelia" }).click();
  await page.getByLabel("Your name").fill(lead.name);
  await page.getByLabel("Mobile number").fill(lead.phone);
  await page.getByLabel("Email (optional)").fill(lead.email);
  await page.getByLabel(/Anything we should know/).fill("Two bedrooms, one cat.");
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${API_URL}/leads` && r.request().method() === "POST"),
    page.getByRole("button", { name: "Send my request" }).click(),
  ]);
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().attribution).toMatchObject({
    utmSource: "google",
    utmMedium: "cpc",
    utmCampaign: lead.campaign,
    gclid: lead.gclid,
  });
  await expect(page.getByRole("status").filter({ hasText: "Thanks, we have your request" })).toBeVisible();
  await context.close();
});

test("the inquiry appears in the already open inbox, routed, with a reply timer and its source", async () => {
  // No reload: the open inbox has to pick it up.
  const row = manager.getByRole("row").filter({ hasText: lead.name });
  await expect(row).toBeVisible({ timeout: 25_000 });
  await expect(row).not.toContainText("Unassigned", { timeout: 25_000 });
  await row.getByText(lead.name).click();
  await expect(drawer(manager).getByText("How it was routed")).toBeVisible();
  await expect(drawer(manager).getByText("First assignment")).toBeVisible();
  await expect(drawer(manager).getByText(/Assigned to \w+/).first()).toBeVisible();
  await expect(drawer(manager).getByText(/Reply within|Waiting/).first()).toBeVisible();
  await expect(drawer(manager).getByText(lead.campaign)).toBeVisible();
  await expect(drawer(manager).getByText(lead.gclid)).toBeVisible();
  await expect(drawer(manager).getByText("Two bedrooms, one cat.")).toBeVisible();
  leadId = new URL(manager.url()).searchParams.get("open") ?? "";
  expect(leadId).not.toBe("");
});

test("the manager hands it to someone else and gives the reason", async () => {
  const token = await apiToken(manager.request, USERS.managerA);
  const current = await manager.request.get(`${API_URL}/leads/${leadId}`, { headers: bearer(token) });
  previousOwner = ((await current.json()) as { assigneeName: string }).assigneeName;

  await drawer(manager).getByRole("button", { name: "Choose someone else" }).click();
  await drawer(manager).getByRole("combobox").click();
  const option = manager
    .getByRole("option", { name: new RegExp(Object.keys(STAFF_A).filter((n) => n !== previousOwner).join("|")) })
    .first();
  owner = ((await option.textContent()) ?? "").replace(/\s*\(.*$/, "").trim();
  await option.click();
  await drawer(manager).getByRole("textbox", { name: /Why/ }).fill(REASON);
  await drawer(manager).getByRole("button", { name: "Hand over" }).click();
  await expect(drawer(manager).getByText(`to ${owner}`).first()).toBeVisible();
  await expect(drawer(manager).getByText(REASON).first()).toBeVisible();
});

test("the manager marks first contact and the reply timer stops", async () => {
  await drawer(manager).getByRole("button", { name: "Mark as replied" }).click();
  await expect(drawer(manager).getByText(/First contact made in/)).toBeVisible();
  await expect(drawer(manager).getByText("The reply clock has stopped.")).toBeVisible();
});

test("the customer record shows the story and where they came from", async () => {
  await drawer(manager).getByRole("link", { name: "Open customer record" }).click();
  await expect(drawer(manager).getByRole("heading", { name: "Where they came from" }).or(drawer(manager).getByText("Where they came from"))).toBeVisible();
  await expect(drawer(manager).getByText(`Deep Clean via Google Ads (${lead.campaign})`)).toBeVisible();
  await expect(drawer(manager).getByText("First contact made", { exact: true })).toBeVisible();
  await expect(drawer(manager).getByText(REASON)).toBeVisible();
  customerId = new URL(manager.url()).searchParams.get("open") ?? "";
  expect(customerId).not.toBe("");
});

test("another city's manager can open neither the inquiry nor the customer, on screen", async ({ browser }) => {
  const context = await newContext(browser);
  const page = await context.newPage();
  await signIn(page, USERS.managerB, `/leads?open=${leadId}`);
  await expect(drawer(page).getByText("You can’t open this inquiry")).toBeVisible();
  await expect(page.getByText(lead.name)).toHaveCount(0);
  await drawer(page).getByRole("button", { name: "Back to the list" }).click();
  // Let the drawer finish closing: a sliding sheet still covers the nav and makes the next click flaky.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: /Customers/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
  await page.getByRole("searchbox").fill(lead.name);
  // The search box writes the URL 200 ms after typing stops, and the router then replaces the address. Wait for that
  // to finish: a link followed while it is still pending is overwritten by it (the open record vanishes on a slow
  // runner), which is not what a person following a shared link does. Zero rows without a search is not an answer.
  await expect(page).toHaveURL(/[?&]q=/);
  await expect(page.getByRole("cell", { name: /^No customers match/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: lead.name, exact: true })).toHaveCount(0);
  // The search box writes ?q= to the address after a 200 ms pause. That count is already 0 before the write
  // happens, so wait for the write itself: if it lands after the link below, it rewrites the address from a
  // stale copy, drops ?open= and closes the drawer. Slow runners (CI) hit exactly that.
  await expect(page).toHaveURL(/[?&]q=/);
  // A shared link, followed inside the running app (a reload would only show the sign-in screen).
  await page.evaluate((id) => {
    history.pushState({}, "", `/customers?open=${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, customerId);
  await expect(drawer(page).getByText("You can’t open this customer")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]open=${customerId}`));
  await context.close();
});

test("another city's manager gets 404 or nothing from every lead and customer route", async ({ request }) => {
  const token = await apiToken(request, USERS.managerB);
  const headers = bearer(token);
  const refused = [
    await request.get(`${API_URL}/leads/${leadId}`, { headers }),
    await request.post(`${API_URL}/leads/${leadId}/contact`, { headers, data: {} }),
    await request.post(`${API_URL}/leads/${leadId}/reassign`, { headers, data: { assigneeId: customerId, reason: "not mine" } }),
    await request.get(`${API_URL}/customers/${customerId}`, { headers }),
    await request.get(`${API_URL}/customers/${customerId}/timeline`, { headers }),
    await request.post(`${API_URL}/customers/${customerId}/notes`, { headers, data: { body: "not mine" } }),
  ];
  expect(refused.map((r) => r.status())).toEqual([404, 404, 404, 404, 404, 404]);
  // Asking for the other city by id gets nothing either.
  const list = await request.get(`${API_URL}/leads?cityId=${CITY.santaAurelia}&pageSize=100`, { headers });
  expect(list.status() === 403 || ((await list.json()) as { items: unknown[] }).items.length === 0).toBe(true);
  const customers = await request.get(`${API_URL}/customers?pageSize=100`, { headers });
  expect(((await customers.json()) as { items: Array<{ cityId: string }> }).items.filter((c) => c.cityId === CITY.santaAurelia)).toEqual([]);
});

test("the new owner (a cleaner) sees the inquiry without the manager's reason or reassign controls", async ({ browser }) => {
  const context = await newContext(browser);
  const page = await context.newPage();
  const tokens = await signIn(page, STAFF_A[owner]!, `/leads?open=${leadId}`);
  await expect(drawer(page).getByText(lead.name).first()).toBeVisible();
  // F2: what the cleaner is told about the routing is about them. Wait for it before checking what is absent.
  await expect(drawer(page).getByText("Assigned to you by a manager")).toBeVisible();
  await expect(page.getByText(REASON)).toHaveCount(0);
  await expect(drawer(page).getByRole("button", { name: "Choose someone else" })).toHaveCount(0);
  const reassign = await page.request.post(`${API_URL}/leads/${leadId}/reassign`, {
    headers: bearer(tokens.accessToken),
    data: { assigneeId: customerId, reason: "cleaners may not" },
  });
  expect(reassign.status()).toBe(403);
  const timeline = await page.request.get(`${API_URL}/customers/${customerId}/timeline`, { headers: bearer(tokens.accessToken) });
  expect(await timeline.text()).not.toContain(REASON);
  await context.close();
});

test("the cleaner's list of what happened does not repeat the first owner's routing text", async ({ browser }) => {
  // Regression guard for D2 (fixed in PR #56): the new owner must not get the first owner's assignment text.
  // The first owner is whoever the round-robin picked, and the city manager takes part in it: it is often the same
  // person who then hands the inquiry over and marks first contact. That person is named on the "First contact made"
  // line as the one who did it, which is not routing text. So every other place is checked for the name, and so is
  // the body of every line, for the name and for the words a routing explanation is made of.
  test.info().annotations.push({ type: "first owner", description: previousOwner });
  const context = await newContext(browser);
  const page = await context.newPage();
  await signIn(page, STAFF_A[owner]!, `/leads?open=${leadId}`);
  await expect(drawer(page).getByText("Assigned to you by a manager")).toBeVisible();
  // Wait for the list itself: "nothing found" means nothing before the list has arrived.
  const events = drawer(page).getByRole("list", { name: "What happened" }).getByRole("listitem");
  await expect(events.filter({ hasText: "First contact made." })).toHaveCount(1);

  const name = new RegExp(`\\b${previousOwner.split(" ")[0]}\\b`);
  const routingWords = /Skipped|at capacity|round-robin|Picked by|previous owner|Moved from|Reason:/i;
  const items = await events.allInnerTexts();
  expect(items.length).toBeGreaterThan(0);
  for (const item of items) {
    const [body = "", ...attribution] = item.split("\n").map((line) => line.trim()).filter(Boolean);
    expect(body, `event text: ${body}`).not.toMatch(name);
    expect(body, `event text: ${body}`).not.toMatch(routingWords);
    // "Just now · <who did it>". The manager of this story made first contact, whoever the first owner was.
    const madeByTheManager = body.startsWith("First contact made") && previousOwner === MANAGER_A_NAME;
    if (!madeByTheManager) expect(attribution.join(" "), `who did it: ${body}`).not.toMatch(name);
  }
  // Everything in the drawer outside that list (the routing panel, the details) must not name the first owner either.
  const list = await drawer(page).getByRole("list", { name: "What happened" }).innerText();
  expect((await drawer(page).innerText()).replace(list, "")).not.toMatch(name);
  await context.close();
});

test("a cleaner who no longer owns it cannot open it", async ({ browser }) => {
  const other = Object.keys(STAFF_A).includes(previousOwner)
    ? previousOwner
    : Object.keys(STAFF_A).find((name) => name !== owner)!;
  const context = await newContext(browser);
  const page = await context.newPage();
  const tokens = await signIn(page, STAFF_A[other]!, `/leads?open=${leadId}`);
  await expect(drawer(page).getByText("You can’t open this inquiry")).toBeVisible();
  const direct = await page.request.get(`${API_URL}/leads/${leadId}`, { headers: bearer(tokens.accessToken) });
  expect(direct.status()).toBe(404);
  await context.close();
});

test("a partner team is refused leads and customers by the API", async ({ request }) => {
  const headers = bearer(await apiToken(request, USERS.subcontractor));
  expect((await request.get(`${API_URL}/leads`, { headers })).status()).toBe(403);
  expect((await request.get(`${API_URL}/customers`, { headers })).status()).toBe(403);
  expect((await request.get(`${API_URL}/leads/${leadId}`)).status()).toBe(401);
  // The public form is the only anonymous write, and an unknown widget key does not get in.
  const bad = await request.post(`${API_URL}/leads`, {
    headers: { "user-agent": `${lead.userAgent}-bad` },
    data: { widgetKey: `${WIDGET_KEY.slice(0, -4)}0000`, cityId: CITY.santaAurelia, serviceId: SERVICE.deepClean, name: "Bad Key", phone: lead.phone, attribution: {} },
  });
  expect(bad.status()).toBe(404);
});

test("the manager merges a duplicate record into the customer", async () => {
  const duplicate = `Dupe ${lead.name}`;
  // A reload drops the in-memory session, so sign in again.
  await signIn(manager, USERS.managerA);
  await manager.getByRole("link", { name: /Customers/ }).first().click();
  await expect(manager.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
  // The list, not just the heading: a sheet opened while the list is still loading is closed when it lands.
  // That is a screen defect with its own test (customers-sheet.spec.ts); this one is about merging.
  await expect(manager.getByRole("table", { name: "Customers" })).toBeVisible();
  await manager.getByRole("button", { name: "Add customer" }).click();
  await drawer(manager).getByLabel("Name or company").fill(duplicate);
  await drawer(manager).getByLabel("Phone").fill(lead.phone.replace("0999", "0998"));
  await drawer(manager).getByRole("button", { name: "Add customer" }).click();
  await expect(manager.getByRole("dialog")).toHaveCount(0);
  await manager.getByRole("searchbox").fill(lead.name);
  await manager.getByRole("cell", { name: duplicate, exact: true }).click();
  await drawer(manager).getByRole("button", { name: "Merge a duplicate" }).click();
  const merge = manager.getByRole("dialog", { name: "Merge a duplicate" });
  await merge.getByRole("textbox", { name: "Find the duplicate record" }).fill(lead.name);
  await merge.getByRole("list", { name: "Possible duplicate records" }).getByRole("button").first().click();
  await expect(merge.getByRole("button", { name: "Merge records" })).toBeDisabled();
  await merge.getByRole("checkbox").check();
  const [response] = await Promise.all([
    manager.waitForResponse((r) => r.url() === `${API_URL}/customers/merge`),
    merge.getByRole("button", { name: "Merge records" }).click(),
  ]);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ survivorId: customerId });
  await expect(manager.getByText("Records merged")).toBeVisible();
  await expect(manager.getByRole("cell", { name: duplicate, exact: true })).toHaveCount(0);
});

test("the merged customer record still opens, however many records were merged into it", async ({ request }) => {
  // BUG (backend): GET /customers/:id answers 500 once a merge note has an id the UUID schema rejects. The id is
  // random (about 7 in 8 fail), so merge five duplicates: all five passing by luck is under 1 in 30,000.
  // Was a 500 (backend, fixed by PR #43). Kept as a regression test. handoffs/2026-12-12-qa-to-backend-real-api.md
  const headers = bearer(await apiToken(request, USERS.managerA));
  for (let i = 0; i < 5; i += 1) {
    const extra = visitor(`Merge${i}`);
    const created = await request.post(`${API_URL}/customers`, { headers, data: { name: extra.name, phone: extra.phone, cityId: CITY.santaAurelia } });
    expect(created.status()).toBe(201);
    const { customer } = (await created.json()) as { customer: { id: string } };
    const merged = await request.post(`${API_URL}/customers/merge`, { headers, data: { survivorId: customerId, duplicateId: customer.id } });
    expect(merged.status()).toBe(200);
  }
  expect((await request.get(`${API_URL}/customers/${customerId}`, { headers })).status()).toBe(200);
});
