/**
 * Staff quote creation against the REAL API: price list to quote with server-side totals (12% VAT), send, the customer link, who may
 * discount, the 422 price-list codes, city scoping, and the partner team seeing neither prices nor quotes. Over HTTP, plus one screen test.
 * Since PR #85 a discount needs a reason and a quote may carry a saved address of its customer (create and PATCH on a draft, booking defaults to it).
 * The mock-mode screen cases for the new quote sheet fields are written after the frontend PR (web/quote-reason-reopen-override) lands.
 */
import { randomInt } from "node:crypto";
import { type APIRequestContext, expect, request as playwrightRequest, test } from "@playwright/test";
import { API_URL, apiToken, bearer, CITY, newContext, SERVICE, signIn, STAFF_A, USERS } from "../fixtures/real";
import { bookJob, callerFor, freeWorkingStart, signInAs } from "../fixtures/jobs";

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
const REASON = "Loyal customer, third clean this year";

interface Address { id: string; line1: string; accessNotes: string | null; contactName: string | null }
const addressesOf = async (who: string, customerId: string) => {
  const r = await get(who, `/customers/${customerId}/addresses`);
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as Address[];
};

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
    discountReason: REASON,
  });
  expect(created.status(), await created.text()).toBe(201);
  const q = await created.json();
  expect(q.status).toBe("DRAFT");
  expect(q.discountReason).toBe(REASON);
  expect(q.addressId ?? null).toBeNull();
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
  const publicBody = await publicPage.text();
  expect(JSON.parse(publicBody).totalMinor).toBe(q.totalMinor);
  expect(publicBody, "the customer never sees why the discount was given").not.toContain(REASON);
  expect(publicBody).not.toContain("discountReason");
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

// ---- discount reason and quote address (PR #85) ----------------------------------------------------------------------------------------
let addrCustomer = ""; // a Santa Aurelia customer with two saved addresses
let mine: Address[] = [];
let neighbourAddress: Address | undefined; // another Santa Aurelia customer's address
let portMarisolAddress: Address | undefined; // another city's address
const UNKNOWN_ID = "00000000-0000-4000-8000-00000000a99f";
const line = () => ({ priceItemId: items[0]!.id, qty: 1 });
const quoteBody = (over: object = {}, customerId = addrCustomer) => ({ cityId: CITY.santaAurelia, customerId, serviceId: SERVICE.deepClean, lines: [line()], ...over });
const draftQuote = async (over: object = {}) => {
  const r = await post("managerA", "/quotes", quoteBody(over));
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()) as { id: string; totalMinor: number; subtotalMinor: number; discountMinor: number; discountReason: string | null; addressId: string | null; taxMinor: number };
};
const patchQuote = (who: string, id: string, data: object) => api.patch(`${API_URL}/quotes/${id}`, { headers: bearer(tokens[who]!), data });
const codeOf = async (r: { json(): Promise<{ code?: string }> }) => (await r.json()).code;

test.describe("discount reason and quote address", () => {
  test.beforeAll(async () => {
    // A customer of Santa Aurelia with two saved addresses: booking a job at a new street adds one when the seed has only one.
    addrCustomer = customerA;
    mine = await addressesOf("managerA", addrCustomer);
    if (mine.length < 2) {
      const crew = await signInAs(api, USERS.subcontractor);
      await bookJob(api, callerFor(api, tokens.managerA!, ""), addrCustomer, crew.userId, await freeWorkingStart(crew.userId, 40, 340), `${randomInt(100, 999)} Qa Second Address Road`);
      mine = await addressesOf("managerA", addrCustomer);
    }
    const list = await (await get("managerA", `/customers?cityId=${CITY.santaAurelia}&pageSize=30`)).json();
    for (const c of list.items as Array<{ id: string }>) {
      if (c.id === addrCustomer) continue;
      const a = await addressesOf("managerA", c.id);
      if (a[0]) {
        neighbourAddress = a[0];
        break;
      }
    }
    const other = await (await get("managerB", "/customers?pageSize=30")).json();
    for (const c of other.items as Array<{ id: string }>) {
      const a = await addressesOf("managerB", c.id);
      if (a[0]) {
        portMarisolAddress = a[0];
        break;
      }
    }
  });

  test("the seed has what these tests need: a customer with two addresses, another customer's address, another city's address", () => {
    expect(addrCustomer, "a Santa Aurelia customer with two saved addresses").not.toBe("");
    expect(neighbourAddress, "another Santa Aurelia customer's address").toBeDefined();
    expect(portMarisolAddress, "a Port Marisol customer's address").toBeDefined();
    expect(mine.map((a) => a.id)).not.toContain(neighbourAddress!.id);
  });

  test("a discount without a reason is 422 discount_reason_required; a reason without a discount is 422 discount_reason_without_discount", async () => {
    const none = await post("managerA", "/quotes", quoteBody({ discountMinor: 5_000 }));
    expect(none.status(), await none.text()).toBe(422);
    expect(await codeOf(none)).toBe("discount_reason_required");
    const zero = await post("managerA", "/quotes", quoteBody({ discountMinor: 0, discountReason: REASON }));
    expect(zero.status(), await zero.text()).toBe(422);
    expect(await codeOf(zero)).toBe("discount_reason_without_discount");
    const omitted = await post("managerA", "/quotes", quoteBody({ discountReason: REASON }));
    expect(omitted.status(), await omitted.text()).toBe(422);
    expect(await codeOf(omitted)).toBe("discount_reason_without_discount");
  });

  test("a reason that is blank, shorter than 3, longer than 500 or holds a NUL character is 400 and nothing is created", async () => {
    for (const [label, reason] of [["two characters", "ab"], ["blank", "     "], ["501 characters", "x".repeat(501)], ["a NUL character", "Loyal\u0000customer"]] as const) {
      const r = await post("managerA", "/quotes", quoteBody({ discountMinor: 5_000, discountReason: reason }));
      expect(r.status(), `${label}: ${await r.text()}`).toBe(400);
    }
    for (const reason of ["abc", "y".repeat(500)]) {
      const r = await post("managerA", "/quotes", quoteBody({ discountMinor: 5_000, discountReason: reason }));
      expect(r.status(), `${reason.length} characters: ${await r.text()}`).toBe(201);
      expect((await r.json()).discountReason).toBe(reason);
    }
  });

  test("a manager's quote at one of the customer's saved addresses comes back with that addressId, and the public page does not show it", async () => {
    const q = await draftQuote({ addressId: mine[0]!.id });
    expect(q.addressId).toBe(mine[0]!.id);
    const sent = await (await post("managerA", `/quotes/${q.id}/send`, { validDays: 7 })).json();
    expect(sent.addressId).toBe(mine[0]!.id);
    const publicBody = await (await api.get(`${API_URL}/public/quotes/${sent.publicToken}`)).text();
    expect(publicBody).not.toContain(mine[0]!.id);
    expect(publicBody).not.toContain(mine[0]!.line1);
    expect(publicBody).not.toContain("addressId");
  });

  test("another customer's address, another city's address and an unknown id are all the same 422 address_not_found, in create and in PATCH", async () => {
    const draft = await draftQuote();
    const seen: Array<{ code?: string; detail?: string }> = [];
    for (const [label, id] of [["another customer's", neighbourAddress!.id], ["another city's", portMarisolAddress!.id], ["unknown", UNKNOWN_ID]] as const) {
      const created = await post("managerA", "/quotes", quoteBody({ addressId: id }));
      expect(created.status(), `create, ${label}: ${await created.text()}`).toBe(422);
      seen.push(await created.json());
      const edited = await patchQuote("managerA", draft.id, { addressId: id });
      expect(edited.status(), `patch, ${label}: ${await edited.text()}`).toBe(422);
      seen.push(await edited.json());
    }
    expect(new Set(seen.map((b) => b.code))).toEqual(new Set(["address_not_found"]));
    expect(new Set(seen.map((b) => b.detail)).size, "the same words for every case, so an id cannot be probed").toBe(1);
    expect((await (await get("managerA", `/quotes/${draft.id}`)).json()).addressId ?? null).toBeNull();
  });

  test("a cleaner cannot choose an address (403 quote_address_needs_manager); a discount is still 403 quote_needs_manager and is checked first", async () => {
    const withAddress = await post("staff", "/quotes", quoteBody({ addressId: mine[0]!.id }));
    expect(withAddress.status(), await withAddress.text()).toBe(403);
    expect(await codeOf(withAddress)).toBe("quote_address_needs_manager");
    const discounted = await post("staff", "/quotes", quoteBody({ discountMinor: 100, discountReason: REASON, addressId: mine[0]!.id }));
    expect(discounted.status(), await discounted.text()).toBe(403);
    expect(await codeOf(discounted)).toBe("quote_needs_manager");
    expect((await get("staff", `/customers/${addrCustomer}/addresses`)).status()).toBe(403);
  });

  test("a cleaner who reads a manager's quote on their own lead sees the address id and never the access notes or the contact", async () => {
    const mineLeads = await (await get("staff", "/leads?pageSize=100")).json();
    // A lead of the cleaner's that is tied to a customer who has a saved address (the quote's customer must be the lead's).
    let picked: { leadId: string; customerId: string; address: Address } | undefined;
    for (const l of mineLeads.items as Array<{ id: string; cityId: string; customerId: string | null }>) {
      if (picked || !l.customerId || l.cityId !== CITY.santaAurelia) continue;
      const a = (await addressesOf("managerA", l.customerId)).find((x) => x.accessNotes) ?? (await addressesOf("managerA", l.customerId))[0];
      if (a) picked = { leadId: l.id, customerId: l.customerId, address: a };
    }
    expect(picked, "the cleaner owns a Santa Aurelia lead with a customer who has an address (seed)").toBeDefined();
    const target = picked!.address;
    const created = await post("managerA", "/quotes", quoteBody({ addressId: target.id, leadId: picked!.leadId }, picked!.customerId));
    expect(created.status(), await created.text()).toBe(201);
    const q = await created.json();
    const asStaff = await get("staff", `/quotes/${q.id}`);
    expect(asStaff.status(), await asStaff.text()).toBe(200);
    const text = await asStaff.text();
    expect(JSON.parse(text).addressId).toBe(target.id);
    // The seed often uses the customer's own name as the site contact, which the cleaner may see on the quote anyway: only check a contact who is someone else.
    const secrets = [target.accessNotes, target.contactName && target.contactName !== q.customerName ? target.contactName : null, target.line1].filter((x): x is string => !!x);
    for (const secret of secrets) expect(text, "STAFF must not see the street, site contact or access notes of a saved address (SEC-39)").not.toContain(secret);
  });

  test("PATCH on a draft changes the discount, the reason and the address, and the server recomputes the totals", async () => {
    const q = await draftQuote({ addressId: mine[0]!.id });
    expect(q.discountMinor).toBe(0);
    const net = q.subtotalMinor - 20_000;
    const a = await patchQuote("managerA", q.id, { discountMinor: 20_000, discountReason: REASON, addressId: mine[1]!.id });
    expect(a.status(), await a.text()).toBe(200);
    expect(await a.json()).toMatchObject({ discountMinor: 20_000, discountReason: REASON, addressId: mine[1]!.id, subtotalMinor: q.subtotalMinor, taxMinor: vat(net), totalMinor: net + vat(net) });
    const reread = await (await get("managerA", `/quotes/${q.id}`)).json();
    expect(reread).toMatchObject({ discountMinor: 20_000, discountReason: REASON, addressId: mine[1]!.id, totalMinor: net + vat(net) });
    // Discount back to 0 drops the reason by itself; null clears the address.
    const b = await patchQuote("managerA", q.id, { discountMinor: 0, addressId: null });
    expect(b.status(), await b.text()).toBe(200);
    expect(await b.json()).toMatchObject({ discountMinor: 0, discountReason: null, addressId: null, totalMinor: q.totalMinor });
  });

  test("PATCH keeps the same pairing rules, an empty body is 400, and the cleaner's limits hold", async () => {
    const q = await draftQuote();
    const noReason = await patchQuote("managerA", q.id, { discountMinor: 100 });
    expect(noReason.status(), await noReason.text()).toBe(422);
    expect(await codeOf(noReason)).toBe("discount_reason_required");
    const noDiscount = await patchQuote("managerA", q.id, { discountReason: REASON });
    expect(noDiscount.status(), await noDiscount.text()).toBe(422);
    expect(await codeOf(noDiscount)).toBe("discount_reason_without_discount");
    expect((await patchQuote("managerA", q.id, {})).status()).toBe(400);
    expect((await patchQuote("managerA", q.id, { status: "ACCEPTED" })).status(), "no way to change the status here").toBe(400);
    const staff = await patchQuote("staff", q.id, { discountMinor: 100, discountReason: REASON });
    expect([403, 404], await staff.text()).toContain(staff.status());
    expect((await patchQuote("managerB", q.id, { discountMinor: 100, discountReason: REASON })).status(), "another city's manager").toBe(404);
    expect([403, 404], "the partner team").toContain((await patchQuote("sub", q.id, { discountMinor: 100, discountReason: REASON })).status());
    expect(await (await get("managerA", `/quotes/${q.id}`)).json()).toMatchObject({ discountMinor: 0, discountReason: null });
  });

  test("a sent quote is frozen: PATCH is 409 quote_frozen and nothing changes (and a draft with a reason survives being sent)", async () => {
    const q = await draftQuote({ discountMinor: 10_000, discountReason: REASON, addressId: mine[0]!.id });
    const sent = await post("managerA", `/quotes/${q.id}/send`, { validDays: 7 });
    expect(sent.status(), await sent.text()).toBe(200);
    for (const data of [{ discountMinor: 0 }, { addressId: mine[1]!.id }, { lines: [line()] }]) {
      const r = await patchQuote("managerA", q.id, data);
      expect(r.status(), `${JSON.stringify(data)}: ${await r.text()}`).toBe(409);
      expect(await codeOf(r)).toBe("quote_frozen");
    }
    expect(await (await get("managerA", `/quotes/${q.id}`)).json()).toMatchObject({ status: "SENT", discountMinor: 10_000, discountReason: REASON, addressId: mine[0]!.id, totalMinor: q.totalMinor });
  });
});

test.describe("booking a quote defaults to the quote's address", () => {
  let manager: Awaited<ReturnType<typeof signInAs>>;
  let crewId = "";
  test.beforeAll(async () => {
    manager = callerFor(api, tokens.managerA!, "");
    crewId = (await signInAs(api, USERS.subcontractor)).userId;
  });
  const acceptedQuoteFor = async (over: object = {}) => {
    const q = await draftQuote(over);
    const sent = await (await post("managerA", `/quotes/${q.id}/send`, { validDays: 7 })).json();
    const accepted = await api.post(`${API_URL}/public/quotes/${sent.publicToken}/accept`, { data: { name: "Teresa Villanueva" }, headers: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
    expect(accepted.status(), await accepted.text()).toBe(200);
    return q.id;
  };
  /** Books `quoteId` with whatever address fields the test gives (maybe none), in a free slot of the partner person, with an override if a clash is reported. */
  const book = async (quoteId: string, place: object) => {
    const start = await freeWorkingStart(crewId, 40, 340);
    const input = { quoteId, serviceId: SERVICE.deepClean, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 2 * 3_600_000).toISOString(), crewUserIds: [crewId], allowOutsideArea: true, ...place };
    return manager.post("/bookings", input);
  };
  const jobAddress = async (bookingResponse: { json(): Promise<{ job: { id: string } }> }) => {
    const job = await (await manager.get(`/jobs/${(await bookingResponse.json()).job.id}`)).json();
    return job.address as { id: string; line1: string };
  };

  test("no address sent: the job is at the quote's address; another saved address sent: that one wins; a new typed address: that one", async () => {
    const fromQuote = await book(await acceptedQuoteFor({ addressId: mine[0]!.id }), {});
    expect(fromQuote.status(), await fromQuote.text()).toBe(201);
    expect(await jobAddress(fromQuote)).toMatchObject({ id: mine[0]!.id, line1: mine[0]!.line1 });

    const other = await book(await acceptedQuoteFor({ addressId: mine[0]!.id }), { addressId: mine[1]!.id });
    expect(other.status(), await other.text()).toBe(201);
    expect(await jobAddress(other)).toMatchObject({ id: mine[1]!.id });

    const typed = `${randomInt(100, 999)} Qa Quote Address Road`;
    const created = await book(await acceptedQuoteFor({ addressId: mine[0]!.id }), { address: { line1: typed, postcode: "1001" } });
    expect(created.status(), await created.text()).toBe(201);
    const a = await jobAddress(created);
    expect(a.line1).toBe(typed);
    expect(a.id).not.toBe(mine[0]!.id);
  });

  test("a quote with no address and none sent is 422 address_required, and no job is made; both addressId and address is 400", async () => {
    const quoteId = await acceptedQuoteFor();
    const r = await book(quoteId, {});
    expect(r.status(), await r.text()).toBe(422);
    expect(await codeOf(r)).toBe("address_required");
    const both = await book(quoteId, { addressId: mine[0]!.id, address: { line1: "1 Qa Road", postcode: "1001" } });
    expect(both.status(), await both.text()).toBe(400);
    // The same quote can still be booked once an address is given: the refusals left nothing behind.
    const ok = await book(quoteId, { addressId: mine[1]!.id });
    expect(ok.status(), await ok.text()).toBe(201);
  });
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
