/**
 * Phase 4b payment screens against the REAL API, without any Stripe key: record cash, cash refund, the clear 503 for every
 * card action, the books agreeing with the payments list, open items, disputes and city scoping.
 * The web app and the API are on different origins (different ports), so the browser's cross-origin rules are part of the
 * test: a header the API does not allow (Idempotency-Key once was not) fails here and nowhere else.
 * The seed has no open items, pay link or dispute, so those rows are written as the database owner.
 */
import { randomInt, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, request as playwrightRequest, test, type APIRequestContext, type BrowserContext } from "@playwright/test";
import { body, type Caller, closeOwner, ownerRows, signInAs } from "../fixtures/jobs";
import { allPages, moneyPost, SANTA_AURELIA, sentInvoice, type SentInvoice } from "../fixtures/payments-real";
import { API_URL, CITY, newContext, signIn, STAFF_A, USERS, WEB_URL } from "../fixtures/real";

test.describe.configure({ mode: "serial" });
// Jobs are made as the owner: the API allows 600 calls a minute per person, and the specs after this one lean on the city manager.

let api: APIRequestContext;
let owner: Caller;
let manager: Caller;
let managerB: Caller;
let sub: Caller;
let staff: Caller;

/** Money as the app writes it. */
const peso = (minor: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(minor / 100);
const tag = () => `qa${Date.now().toString(36)}${randomInt(1000, 9999)}`;

interface Payment { id: string; invoiceId: string | null; cityId: string; status: string; method: string; kind: string; amountMinor: number; refundedMinor: number; linkOpen: boolean }
interface Row { invoiceId: string; cityId: string; state: string; status: string; totalMinor: number; computedPaidMinor: number; receivedMinor: number; refundedMinor: number; amountDueMinor: number }
interface Summary { invoiceCount: number; matched: number; open: number; mismatched: number; invoicedMinor: number; receivedMinor: number; refundedMinor: number; outstandingMinor: number; creditMinor: number }

const day = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const range = () => `from=${day(-364)}&to=${day(0)}`;

const paymentsOf = async (invoiceId: string, who: Caller = owner) => (await allPages<Payment>(who, `/payments?invoiceId=${invoiceId}`)).items;
const invoiceOf = async (id: string) => (await (await owner.get(`/invoices/${id}`)).json()) as { status: string; paidMinor: number; amountDueMinor: number };

test.beforeAll(async () => {
  api = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}` } });
  owner = await signInAs(api, USERS.admin);
  manager = await signInAs(api, USERS.managerA);
  managerB = await signInAs(api, USERS.managerB);
  sub = await signInAs(api, USERS.subcontractor);
  staff = await signInAs(api, STAFF_A["Bea Guevarra"]!);
});

test.afterAll(async () => {
  await api?.dispose();
  await closeOwner();
});

test.describe("over HTTP", () => {
  test("web and API are different origins, and the preflight allows Idempotency-Key for the web app only", async () => {
    expect(new URL(WEB_URL).origin).not.toBe(new URL(API_URL).origin);
    const preflight = (origin: string) => api.fetch(`${API_URL}/invoices/${randomUUID()}/payments`, { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type,idempotency-key" } });
    const ours = (await preflight(WEB_URL)).headers();
    expect(ours["access-control-allow-origin"]).toBe(WEB_URL);
    expect(ours["access-control-allow-headers"]?.toLowerCase()).toContain("idempotency-key");
    expect((await preflight("http://localhost:1")).headers()["access-control-allow-origin"]).toBeUndefined();
  });

  test("cash in two parts: a replayed key records once, more than is owed is 422, 1 centavo at a time adds up", async () => {
    const inv = await sentInvoice(owner, sub);
    const take = (amountMinor: number, key?: string) => moneyPost(api, owner, `/invoices/${inv.id}/payments`, { amountMinor, method: "CASH", receivedAt: new Date(Date.now() - 1000).toISOString() }, key);

    const over = await take(inv.totalMinor + 1);
    expect(over.status()).toBe(422);
    expect(await over.json()).toMatchObject({ code: "payment_exceeds_balance" });

    const key = randomUUID();
    const receivedAt = new Date(Date.now() - 1000).toISOString();
    const once = { amountMinor: 1, method: "CASH", receivedAt };
    const first = await moneyPost(api, owner, `/invoices/${inv.id}/payments`, once, key);
    expect(first.status(), await body(first)).toBe(201);
    const again = await moneyPost(api, owner, `/invoices/${inv.id}/payments`, once, key);
    expect((await again.json()).id).toBe((await first.json()).id);
    expect((await moneyPost(api, owner, `/invoices/${inv.id}/payments`, { ...once, amountMinor: 2 }, key)).status()).toBe(422);
    expect(await invoiceOf(inv.id)).toMatchObject({ status: "PART_PAID", paidMinor: 1, amountDueMinor: inv.totalMinor - 1 });

    expect((await take(inv.totalMinor - 1)).status()).toBe(201);
    expect(await invoiceOf(inv.id)).toMatchObject({ status: "PAID", paidMinor: inv.totalMinor, amountDueMinor: 0 });
    expect((await paymentsOf(inv.id)).map((p) => p.amountMinor).sort((a, b) => a - b)).toEqual([1, inv.totalMinor - 1]);
  });

  test("a city manager reads their own city only and moves no money by hand; staff and partners read nothing", async () => {
    const inv = await sentInvoice(owner, sub);
    const input = { amountMinor: 100, method: "CASH", receivedAt: new Date(Date.now() - 1000).toISOString() };
    expect((await moneyPost(api, manager, `/invoices/${inv.id}/payments`, input)).status()).toBe(403);
    expect((await moneyPost(api, owner, `/invoices/${inv.id}/payments`, input)).status()).toBe(201);
    const [paid] = await paymentsOf(inv.id);
    expect((await moneyPost(api, manager, `/payments/${paid!.id}/refunds`, { amountMinor: 100, reason: "qa" + tag() })).status()).toBe(403);

    // The other city's manager: nothing by id, nothing in any list.
    // With no Stripe keys a pay link stops before the invoice is looked up, so the answer must not tell a real id from a made-up one.
    const link = (id: string) => moneyPost(api, managerB, `/invoices/${id}/payment-link`, {});
    expect([(await link(inv.id)).status(), (await link(randomUUID())).status()]).toEqual([503, 503]);
    const cancel = (id: string) => moneyPost(api, managerB, `/payments/${id}/cancel-link`, {});
    expect([(await cancel(paid!.id)).status(), (await cancel(randomUUID())).status()]).toEqual([503, 503]);
    expect((await allPages<Payment>(managerB, `/payments?invoiceId=${inv.id}`)).total).toBe(0);
    for (const who of [manager, managerB]) {
      const mine = who === manager ? CITY.santaAurelia : CITY.portMarisol;
      const other = who === manager ? CITY.portMarisol : CITY.santaAurelia;
      for (const path of ["/payments", `/reconciliation?${range()}`, "/reconciliation/anomalies"]) {
        const all = await allPages<{ cityId: string }>(who, path);
        expect(all.items.every((i) => i.cityId === mine), `${path} holds only the manager's city`).toBe(true);
        const asked = await allPages<{ cityId: string }>(who, `${path}${path.includes("?") ? "&" : "?"}cityId=${other}`);
        expect(asked.items.filter((i) => i.cityId === other), `${path}?cityId=other`).toEqual([]);
      }
    }
    for (const who of [staff, sub]) {
      for (const path of ["/payments", `/reconciliation?${range()}`, "/reconciliation/anomalies"]) expect((await who.get(path)).status(), path).toBe(403);
      expect((await moneyPost(api, who, `/invoices/${inv.id}/payment-link`, {})).status()).toBe(403);
      expect((await who.get(`/invoices/${inv.id}`)).status()).toBe(403);
      expect((await moneyPost(api, who, `/invoices/${inv.id}/payments`, input)).status()).toBe(403);
    }
  });

  test("the books agree with the payments list, invoice by invoice and in total, to the centavo", async () => {
    for (const who of [owner, manager]) {
      const books = await allPages<Row>(who, `/reconciliation?${range()}`);
      const summary = books.first.summary as Summary;
      const payments = (await allPages<Payment>(who, "/payments")).items;
      const by = new Map<string, { gross: number; refunded: number }>();
      for (const p of payments) {
        if (!p.invoiceId || (p.status !== "SUCCEEDED" && p.status !== "REFUNDED")) continue;
        const sum = by.get(p.invoiceId) ?? { gross: 0, refunded: 0 };
        sum.gross += p.amountMinor;
        sum.refunded += p.refundedMinor;
        by.set(p.invoiceId, sum);
      }
      expect(books.items.length).toBeGreaterThan(10);
      for (const row of books.items) {
        const sum = by.get(row.invoiceId) ?? { gross: 0, refunded: 0 };
        expect({ id: row.invoiceId, net: row.computedPaidMinor, refunded: row.refundedMinor }).toEqual({ id: row.invoiceId, net: sum.gross - sum.refunded, refunded: sum.refunded });
      }
      const total = (pick: (r: Row) => number) => books.items.reduce((s, r) => s + pick(r), 0);
      expect(summary).toMatchObject({
        invoiceCount: books.items.length,
        invoicedMinor: total((r) => (r.status === "VOID" ? 0 : r.totalMinor)),
        receivedMinor: total((r) => r.receivedMinor),
        refundedMinor: total((r) => r.refundedMinor),
        outstandingMinor: total((r) => r.amountDueMinor),
      });
    }
  });
});

test.describe("on screen", () => {
  let context: BrowserContext;
  let page: Page;
  let inv: SentInvoice;
  let consoleErrors: string[] = [];

  const main = () => page.getByRole("main");
  const getPaid = () => page.getByRole("region", { name: "Get paid" });
  /** Client-side navigation: a reload would sign us out (tokens live in memory only). */
  const openInvoice = async (number: string) => {
    await page.getByRole("navigation", { name: "Money screens" }).or(page.getByRole("navigation", { name: "Main" })).first().waitFor();
    await page.getByRole("link", { name: "Invoices", exact: true }).first().click();
    await page.getByRole("searchbox", { name: "Search by number, name or job" }).fill(number);
    await main().getByRole("button", { name: new RegExp(`^${number}`) }).click();
    await expect(main().getByRole("heading", { level: 2, name: number })).toBeVisible();
  };
  const goPayments = async () => {
    await page.getByRole("navigation", { name: "Money screens" }).getByRole("link", { name: "Payments" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Payments" })).toBeVisible();
  };
  const rowsFor = () => main().getByRole("list", { name: "Payment list" }).getByRole("listitem").filter({ hasText: inv.number });

  test.beforeAll(async ({ browser }) => {
    inv = await sentInvoice(owner, sub);
    context = await newContext(browser, { viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Manila", locale: "en-PH" });
    page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    page.on("console", (m) => void (m.type() === "error" && consoleErrors.push(m.text())));
    await signIn(page, USERS.admin, "/invoices");
  });
  test.afterAll(async () => {
    await context?.close();
  });

  test("Get pay link without Stripe says card payments are off, keeps no payment, and leaves cash available", async () => {
    await openInvoice(inv.number);
    await getPaid().getByRole("button", { name: "Get pay link" }).click();
    await expect(getPaid().getByRole("alert")).toContainText("Card payments are off right now. Nothing was charged.");
    await expect(getPaid().getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(getPaid().getByRole("button", { name: "Record payment" })).toBeEnabled();
    expect((await paymentsOf(inv.id)).filter((p) => p.status === "PENDING" || p.status === "SUCCEEDED")).toEqual([]);
    expect(await invoiceOf(inv.id)).toMatchObject({ status: "SENT", paidMinor: 0 });
  });

  test("record a part and then the rest from the browser: Part paid, then Paid, and the payments screen shows both", async () => {
    consoleErrors = [];
    await getPaid().getByRole("button", { name: "Record payment" }).click();
    const dialog = page.getByRole("dialog", { name: "Record a payment" });
    await dialog.getByLabel("Amount (₱)").fill(((inv.totalMinor - 40_000) / 100).toFixed(2));
    await dialog.getByRole("button", { name: "Record payment" }).click();
    await expect(dialog).toBeHidden();
    await expect(main().getByText("Part paid").first()).toBeVisible();
    await getPaid().getByRole("button", { name: "Record payment" }).click();
    await expect(dialog.getByLabel("Amount (₱)")).toHaveValue("400.00");
    await dialog.getByRole("button", { name: "Record payment" }).click();
    await expect(dialog).toBeHidden();
    await expect(getPaid()).toHaveCount(0);
    expect(await invoiceOf(inv.id)).toMatchObject({ status: "PAID", paidMinor: inv.totalMinor, amountDueMinor: 0 });
    expect(consoleErrors.filter((t) => /CORS|blocked/i.test(t))).toEqual([]);

    await goPayments();
    await expect(rowsFor()).toHaveCount(2);
    await expect(rowsFor().filter({ hasText: peso(inv.totalMinor - 40_000) })).toContainText("Cash");
    await expect(rowsFor().filter({ hasText: peso(40_000) })).toContainText("Received");
  });

  test("refund cash in part and then the rest: each is done at once, the maximum follows, and the books count it", async () => {
    const row = () => rowsFor().filter({ hasText: peso(40_000) }).first();
    const dialog = page.getByRole("dialog");
    await row().getByRole("button", { name: /^Refund/ }).click();
    await expect(dialog).toContainText(`Up to ${peso(40_000)}.`);
    await dialog.getByLabel("Amount to refund (₱)").fill("400.01");
    await dialog.getByLabel("Why is it being refunded?").fill("Qa part refund");
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(dialog.getByText(`You can refund at most ${peso(40_000)}.`)).toBeVisible();
    await dialog.getByLabel("Amount to refund (₱)").fill("0.01");
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Refund recorded" })).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(row()).toContainText("Received, part refunded");
    await expect(row()).toContainText("₱0.01 refunded");

    await row().getByRole("button", { name: /^Refund/ }).click();
    await expect(dialog.getByLabel("Amount to refund (₱)")).toHaveValue("399.99");
    await dialog.getByLabel("Why is it being refunded?").fill("Qa rest of it");
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(row()).toContainText("Refunded");
    await expect(row().getByRole("button", { name: /^Refund/ })).toHaveCount(0);
    expect(await invoiceOf(inv.id)).toMatchObject({ status: "PART_PAID", paidMinor: inv.totalMinor - 40_000, amountDueMinor: 40_000 });
  });

  test("Check the books shows the API's totals for the dates, and a date problem in words", async () => {
    await page.getByRole("navigation", { name: "Money screens" }).getByRole("link", { name: "Check the books" }).click();
    await page.getByRole("group", { name: "Quick dates" }).getByRole("button", { name: "1 year" }).click();
    const summary = (await allPages<Row>(owner, `/reconciliation?${range()}`)).first.summary as Summary;
    const glance = page.getByRole("region", { name: "Books at a glance" });
    for (const [label, minor] of [["Billed", summary.invoicedMinor], ["Received", summary.receivedMinor], ["Refunded", summary.refundedMinor], ["Still to come in", summary.outstandingMinor], ["Owed back to customers", summary.creditMinor]] as const) {
      await expect(glance.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("+ dd")).toHaveAttribute("title", peso(minor));
    }
    await expect(glance).toContainText(`Out of ${summary.invoiceCount} invoices sent in these dates.`);
    for (const [name, n] of [["Needs checking", summary.mismatched], ["Still owing", summary.open], ["Matched", summary.matched]] as const) {
      await expect(glance.getByRole("button", { name: new RegExp(`^${name} ?${n}$`) })).toBeVisible();
    }
    await page.getByLabel("Sent from").fill(day(0));
    // Each box writes both dates from what was last drawn: let the screen catch up before typing in the other one.
    await expect(page).toHaveURL(new RegExp(`from=${day(0)}`));
    await page.getByLabel("To", { exact: true }).fill(day(-3));
    await expect(main().getByRole("alert")).toContainText("The start date must be on or before the end date.");
    await page.getByRole("group", { name: "Quick dates" }).getByRole("button", { name: "90 days" }).click();
    await expect(glance).toBeVisible();
  });

  test("card actions on a card payment and an open link say why they failed, and nothing is kept", async () => {
    const card = await sentInvoice(owner, sub);
    // An open link the API could not have made without Stripe: written as the owner, then cancelled from the screen.
    const session = ["cs", "test", tag()].join("_");
    await ownerRows(
      `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", status, method, "amountMinor", "providerRef", "providerUrl", "providerExpiresAt", "createdAt", "updatedAt")
       SELECT gen_random_uuid(), "companyId", "cityId", id, 'PENDING', 'CARD', "totalMinor" - "paidMinor", $2, $3, now() + interval '20 hours', now(), now() FROM invoices WHERE id = $1::uuid RETURNING id`,
      card.id,
      session,
      `https://checkout.stripe.com/c/pay/${session}`,
    );
    await openInvoice(card.number);
    await expect(getPaid()).toContainText(`A pay link for ${peso(card.totalMinor)} is out.`);
    await expect(getPaid().getByRole("button", { name: "Record payment" })).toBeDisabled();
    await getPaid().getByRole("button", { name: "Cancel link" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel the link" }).click();
    await expect(page.getByText("The link could not be cancelled yet, so it is still open. Try again in a minute.")).toBeVisible();
    await expect(getPaid()).toContainText("is out.");
    expect((await paymentsOf(card.id)).map((p) => p.status)).toEqual(["PENDING"]);

    // A card refund: any received card payment of the seed.
    const paid = (await allPages<Payment & { pendingRefundMinor: number; customerName: string; invoiceNumber: string }>(owner, "/payments?status=SUCCEEDED&method=CARD")).items.find((p) => p.invoiceId && p.refundedMinor === 0)!;
    await goPayments();
    await openInvoice(paid.invoiceNumber);
    await main().getByRole("link", { name: "See these in Payments" }).click();
    const row = main().getByRole("list", { name: "Payment list" }).getByRole("listitem").filter({ has: page.getByRole("button", { name: /^Refund/ }) }).first();
    await row.getByRole("button", { name: /^Refund/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Why is it being refunded?").fill("Qa card refund");
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("The card refund could not be made. Nothing was refunded.");
    await dialog.getByRole("button", { name: "Keep the payment" }).click();
    await expect(row).not.toContainText("waiting for the bank");
    const after = (await allPages<Payment & { pendingRefundMinor: number }>(owner, `/payments?invoiceId=${paid.invoiceId}`)).items.find((p) => p.id === paid.id)!;
    expect(after).toMatchObject({ refundedMinor: 0, pendingRefundMinor: 0, status: "SUCCEEDED" });
  });

  test("a disputed payment says so, never 'refund', and has no Refund button; axe is clean on it", async () => {
    const paid = (await allPages<Payment & { invoiceNumber: string; pendingDisputeMinor: number }>(owner, "/payments?status=SUCCEEDED&method=CARD")).items.filter((p) => p.invoiceId && p.refundedMinor === 0 && p.pendingDisputeMinor === 0).at(-1)!;
    await ownerRows(
      `INSERT INTO refunds (id, "companyId", "cityId", "paymentId", kind, status, "amountMinor", "providerRef")
       SELECT gen_random_uuid(), "companyId", "cityId", id, 'CHARGEBACK', 'PENDING', "amountMinor", $2 FROM payments WHERE id = $1::uuid RETURNING id`,
      paid.id,
      ["dp", tag()].join("_"),
    );
    await openInvoice(paid.invoiceNumber);
    await main().getByRole("link", { name: "See these in Payments" }).click();
    const row = main().getByRole("list", { name: "Payment list" }).getByRole("listitem").filter({ hasText: "disputed" });
    await expect(row).toContainText(`The customer disputed ${peso(paid.amountMinor)} with their bank`);
    await expect(row).not.toContainText(/refund/i);
    await expect(row.getByRole("button")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
    expect((await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  });

  test("open items: the city manager reads only their own city with no button; the owner marks one handled once", async ({ browser }) => {
    const note = tag();
    const add = (invoiceId: string) =>
      ownerRows(
        `INSERT INTO payment_anomalies ("companyId", "cityId", "invoiceId", kind, "eventId", "amountMinor")
         SELECT "companyId", "cityId", id, 'ORPHAN_PAYMENT', $2, 12345 FROM invoices WHERE id = $1::uuid RETURNING id`,
        invoiceId,
        `qa-${note}-${invoiceId}`,
      );
    const theirs = (await allPages<{ id: string; status: string }>(managerB, "/invoices")).items.find((i) => i.status !== "DRAFT")!;
    const [mine] = (await add(inv.id)) as Array<{ id: string }>;
    const [other] = (await add(theirs.id)) as Array<{ id: string }>;
    const seenBy = async (who: Caller) => (await allPages<{ id: string }>(who, "/reconciliation/anomalies")).items.map((a) => a.id);
    expect(await seenBy(manager)).toContain(mine!.id);
    expect(await seenBy(manager)).not.toContain(other!.id);
    expect(await seenBy(managerB)).not.toContain(mine!.id);
    for (const who of [manager, managerB]) expect((await who.post(`/reconciliation/anomalies/${mine!.id}/resolve`, { note: "not mine to close" })).status()).toBe(403);

    const cityManager = await newContext(browser);
    try {
      const p = await cityManager.newPage();
      await signIn(p, USERS.managerA, "/invoices/books");
      const items = p.getByRole("list", { name: "Open items" });
      await expect(items.getByRole("listitem").filter({ hasText: inv.number })).toContainText("₱123.45");
      await expect(p.getByRole("button", { name: /^Mark handled/ })).toHaveCount(0);
      await expect(p.getByRole("combobox", { name: "City" })).toHaveCount(0);
    } finally {
      await cityManager.close();
    }

    await page.getByRole("navigation", { name: "Money screens" }).getByRole("link", { name: "Check the books" }).click();
    const button = page.getByRole("button", { name: new RegExp(`^Mark handled: .*${inv.number}`) });
    await button.click();
    const dialog = page.getByRole("dialog", { name: "Mark as handled" });
    await dialog.getByLabel("What did you check or do?").fill("ok");
    await dialog.getByRole("button", { name: "Mark handled" }).click();
    await expect(dialog.getByText(/at least 3|3 (to|or more)|3 characters/i).first()).toBeVisible();
    // Someone else handles it while the dialog is open.
    expect((await owner.post(`/reconciliation/anomalies/${mine!.id}/resolve`, { note: "handled elsewhere" })).status()).toBe(200);
    await dialog.getByLabel("What did you check or do?").fill("Checked with the bank");
    await dialog.getByRole("button", { name: "Mark handled" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Someone already marked this handled");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(button).toHaveCount(0);
    expect((await owner.post(`/reconciliation/anomalies/${other!.id}/resolve`, { note: "Qa tidy up" })).status()).toBe(200);
  });
});
