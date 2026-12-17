/**
 * Staff quote creation against the REAL API: price list to quote with server-side totals (12% VAT), send, the customer link, who may
 * discount, the 422 price-list codes, city scoping, and the partner team seeing neither prices nor quotes. Over HTTP, plus one screen test.
 * Not tested on purpose: the discount reason and a quote address (neither is in the API yet).
 */
import { randomInt } from "node:crypto";
import { type APIRequestContext, expect, request as playwrightRequest, test } from "@playwright/test";
import { API_URL, apiToken, bearer, CITY, newContext, SERVICE, signIn, STAFF_A, USERS } from "../fixtures/real";

test.describe.configure({ mode: "serial" });

interface Item { id: string; serviceId: string; cityId: string | null; name: string; unitPriceMinor: number }

let api: APIRequestContext;
const tokens: Record<string, string> = {};
let customerA = "";
let items: Item[] = [];
let otherServiceItem: Item | undefined;

const get = (who: string, path: string) => api.get(`${API_URL}${path}`, { headers: bearer(tokens[who]!) });
const post = (who: string, path: string, data: object = {}) => api.post(`${API_URL}${path}`, { headers: bearer(tokens[who]!), data });
/** 12% VAT on the amount after discount, to the centavo (seed prices are whole pesos, so there is no rounding tie). */
const vat = (netMinor: number) => Math.round(netMinor * 0.12);

test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  tokens.managerA = await apiToken(api, USERS.managerA);
  tokens.managerB = await apiToken(api, USERS.managerB);
  tokens.sub = await apiToken(api, USERS.subcontractor);
  const staff = await api.post(`${API_URL}/auth/login`, { data: { email: STAFF_A["Bea Guevarra"], password: process.env.SEED_PASSWORD ?? "demo-password", companySlug: "lumbayan-demo" } });
  expect(staff.status()).toBe(200);
  tokens.staff = (await staff.json()).accessToken;
  const customers = await get("managerA", `/customers?cityId=${CITY.santaAurelia}&pageSize=5`);
  expect(customers.status(), await customers.text()).toBe(200);
  customerA = (await customers.json()).items[0].id;
  const list = await get("managerA", `/price-items?cityId=${CITY.santaAurelia}`);
  expect(list.status(), await list.text()).toBe(200);
  const all = (await list.json()) as Item[];
  items = all.filter((i) => i.serviceId === SERVICE.deepClean);
  otherServiceItem = all.find((i) => i.serviceId !== SERVICE.deepClean);
});
test.afterAll(async () => {
  await api.dispose();
});

test("the price list for a city and cleaning has items with whole-peso prices, and a partner team cannot read it", async () => {
  expect(items.length).toBeGreaterThan(1);
  for (const i of items) expect(Number.isInteger(i.unitPriceMinor) && i.unitPriceMinor > 0).toBe(true);
  expect(otherServiceItem, "the seed sells more than one cleaning").toBeDefined();
  expect([401, 403]).toContain((await get("sub", `/price-items?cityId=${CITY.santaAurelia}`)).status());
});

test("a manager's quote from price-list items and a discount gets its subtotal, 12% VAT and total from the server", async () => {
  const [a, b] = items as [Item, Item];
  const subtotal = 2 * a.unitPriceMinor + b.unitPriceMinor;
  const discount = 10_000;
  const created = await post("managerA", "/quotes", {
    cityId: CITY.santaAurelia,
    customerId: customerA,
    serviceId: SERVICE.deepClean,
    lines: [{ priceItemId: a.id, qty: 2 }, { priceItemId: b.id, qty: 1 }],
    discountMinor: discount,
  });
  expect(created.status(), await created.text()).toBe(201);
  const q = await created.json();
  expect(q.status).toBe("DRAFT");
  expect(q.subtotalMinor).toBe(subtotal);
  expect(q.discountMinor).toBe(discount);
  expect(q.taxMinor).toBe(vat(subtotal - discount));
  expect(q.totalMinor).toBe(subtotal - discount + vat(subtotal - discount));
  expect(q.depositMinor + q.balanceMinor).toBe(q.totalMinor);
  expect(q.lines.map((l: { priceItemId: string; qty: number }) => [l.priceItemId, l.qty])).toEqual([[a.id, 2], [b.id, 1]]);
  expect(q.publicToken ?? null).toBeNull(); // a draft has no customer link yet

  const sent = await post("managerA", `/quotes/${q.id}/send`, { validDays: 7 });
  expect(sent.status(), await sent.text()).toBe(200);
  const s = await sent.json();
  expect(s.status).toBe("SENT");
  expect(s.publicToken).toMatch(/\S{16,}/);
  expect(s.totalMinor).toBe(q.totalMinor);
  const publicPage = await api.get(`${API_URL}/public/quotes/${s.publicToken}`);
  expect(publicPage.status()).toBe(200);
  expect((await publicPage.json()).totalMinor).toBe(q.totalMinor);
});

test("a client-sent price on a price-list line is refused, and the price always comes from the list", async () => {
  const a = items[0]!;
  const r = await post("managerA", "/quotes", { cityId: CITY.santaAurelia, customerId: customerA, lines: [{ priceItemId: a.id, qty: 1, unitPriceMinor: 1 }] });
  expect(r.status(), await r.text()).toBe(400);
});

test("422 price_item_other_service and quote_service_needs_price_item carry their codes", async () => {
  const other = await post("managerA", "/quotes", {
    cityId: CITY.santaAurelia,
    customerId: customerA,
    serviceId: SERVICE.deepClean,
    lines: [{ priceItemId: otherServiceItem!.id, qty: 1 }],
  });
  expect(other.status(), await other.text()).toBe(422);
  expect((await other.json()).code).toBe("price_item_other_service");

  const none = await post("managerA", "/quotes", {
    cityId: CITY.santaAurelia,
    customerId: customerA,
    serviceId: SERVICE.deepClean,
    lines: [{ description: "Qa hand-priced extra", unitPriceMinor: 50_000, qty: 1 }],
  });
  expect(none.status(), await none.text()).toBe(422);
  expect((await none.json()).code).toBe("quote_service_needs_price_item");
});

test("a cleaner cannot discount or hand-price a quote: 403 quote_needs_manager", async () => {
  const a = items[0]!;
  const discounted = await post("staff", "/quotes", { cityId: CITY.santaAurelia, customerId: customerA, lines: [{ priceItemId: a.id, qty: 1 }], discountMinor: 100 });
  expect(discounted.status(), await discounted.text()).toBe(403);
  expect((await discounted.json()).code).toBe("quote_needs_manager");
  const custom = await post("staff", "/quotes", { cityId: CITY.santaAurelia, customerId: customerA, lines: [{ description: "Qa custom price", unitPriceMinor: 100, qty: 1 }] });
  expect(custom.status(), await custom.text()).toBe(403);
  expect((await custom.json()).code).toBe("quote_needs_manager");
});

test("the partner team gets 403 for quotes and cannot create one", async () => {
  expect([403, 404]).toContain((await get("sub", "/quotes")).status());
  const r = await post("sub", "/quotes", { cityId: CITY.santaAurelia, customerId: customerA, lines: [{ priceItemId: items[0]!.id, qty: 1 }] });
  expect([403, 404]).toContain(r.status());
});

test("a manager of another city sees none of this city's quotes and cannot make one for its customer", async () => {
  const mine = await (await get("managerA", `/quotes?cityId=${CITY.santaAurelia}`)).json();
  expect(mine.items.length).toBeGreaterThan(0);
  const quoteId = mine.items[0].id as string;
  expect([403, 404]).toContain((await get("managerB", `/quotes/${quoteId}`)).status());
  const theirs = await get("managerB", "/quotes");
  expect(theirs.status()).toBe(200);
  expect((await theirs.json()).items.map((q: { id: string }) => q.id)).not.toContain(quoteId);
  const r = await post("managerB", "/quotes", { cityId: CITY.santaAurelia, customerId: customerA, lines: [{ priceItemId: items[0]!.id, qty: 1 }] });
  expect([403, 404, 422]).toContain(r.status());
});

test("the screen: a manager makes a quote from price-list items, sees the live total, sends it and gets the customer link", async ({ browser }) => {
  const context = await newContext(browser, { reducedMotion: "reduce" });
  const page = await context.newPage();
  try {
    await signIn(page, USERS.managerA, "/quotes");
    await expect(page.getByRole("heading", { level: 1, name: "Quotes" })).toBeVisible();
    await page.getByRole("button", { name: "New quote" }).click();
    const sheet = page.getByRole("dialog", { name: "New quote" });
    await sheet.locator("#field-customerId").click();
    await page.getByRole("option").first().click();
    await sheet.locator("#field-serviceId").click();
    await page.getByRole("option").first().click();
    await expect(sheet.getByRole("list", { name: "Price list" })).toBeVisible();
    await sheet.getByRole("button", { name: /^One more, Quantity of / }).first().click();
    await expect(sheet.getByTestId("quote-totals")).toContainText("VAT 12%");
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(page.getByTestId("quote-saved-money")).toContainText("Deposit when accepted");
    await page.getByRole("button", { name: "Send quote" }).click();
    const link = await page.getByTestId("quote-link-panel").getByRole("textbox").inputValue();
    expect(link).toMatch(/\/quote\/\S+$/);
  } finally {
    await context.close();
  }
});
