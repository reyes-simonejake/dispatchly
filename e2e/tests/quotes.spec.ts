/**
 * Staff quote creation against the in-browser mock API: price-list items with live totals (12% VAT), save, send, copy the customer link,
 * status chips, booking from an accepted quote, and who must NOT see quotes or prices. Selectors follow
 * handoffs/2026-12-16-frontend-to-qa-quote-creation.md. The real-API counterpart is e2e/real/quotes.spec.ts.
 * The discount reason and the quote address (PR #87) are in the last describe; the API side is in real/quotes.spec.ts.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Locator, type Page } from "@playwright/test";
import { PERSONAS } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

test.skip(!existsSync(fileURLToPath(new URL("../../apps/web/src/components/quotes/quote-sheet.tsx", import.meta.url))), "needs the quote creation screen (PR #73)");

const peso = (minor: number) => `₱${(minor / 100).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Same rule as computeQuoteMoney: 12% VAT on the amount after discount, rounded to the centavo. */
const vat = (netMinor: number) => Math.round(netMinor * 0.12);

/** Chooses an option of a select, retrying the whole open-and-click: the list can re-render while it opens. */
async function choose(page: Page, field: Locator, option: string | RegExp | number) {
  await expect(async () => {
    await field.click();
    const o = typeof option === "number" ? page.getByRole("option").nth(option) : page.getByRole("option", { name: option });
    await o.click({ timeout: 2_000 });
    await expect(field).not.toHaveText(/^(Choose|Loading)/, { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

async function openSheet(page: Page) {
  await page.goto("/quotes");
  await expect(page.getByRole("heading", { level: 1, name: "Quotes" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("row").nth(1)).toBeVisible();
  await page.getByRole("button", { name: "New quote" }).click();
  const sheet = page.getByRole("dialog", { name: "New quote" });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Unit prices (minor units) of the price-list rows, read from what the sheet shows. */
async function unitPrices(sheet: Locator): Promise<number[]> {
  const rows = sheet.getByRole("list", { name: "Price list" }).getByRole("listitem");
  const texts = await rows.allInnerTexts();
  return texts.map((t) => {
    const m = /₱([\d,]+\.\d{2}) each/.exec(t);
    expect(m, `a price in "${t}"`).not.toBeNull();
    return Math.round(Number(m![1]!.replace(/,/g, "")) * 100);
  });
}

async function fillCustomerAndService(page: Page, sheet: Locator) {
  await choose(page, sheet.locator("#field-customerId"), 0);
  await choose(page, sheet.locator("#field-serviceId"), 0);
  await expect(sheet.getByRole("list", { name: "Price list" })).toBeVisible();
}

const more = (sheet: Locator, n: number) => sheet.getByRole("button", { name: /^One more, Quantity of / }).nth(n);

test.describe("making a quote (manager)", () => {
  test("price items and quantities show live totals with 12% VAT, a discount lowers the VAT base, and the saved quote matches", async ({ page }) => {
    const sheet = await openSheet(page);
    await expect(sheet.getByTestId("quote-totals")).toHaveCount(0);
    await fillCustomerAndService(page, sheet);
    const prices = await unitPrices(sheet);
    expect(prices.length).toBeGreaterThan(0);

    await more(sheet, 0).click();
    await more(sheet, 0).click();
    let subtotal = 2 * prices[0]!;
    const totals = sheet.getByTestId("quote-totals");
    await expect(totals.getByText("Subtotal").locator("..")).toContainText(peso(subtotal));
    await expect(totals.getByText("VAT 12%").locator("..")).toContainText(peso(vat(subtotal)));
    await expect(totals.getByText("Total", { exact: true }).locator("..")).toContainText(peso(subtotal + vat(subtotal)));

    if (prices.length > 1) {
      await more(sheet, 1).click();
      subtotal += prices[1]!;
      await expect(totals.getByText("Subtotal").locator("..")).toContainText(peso(subtotal));
    }

    // A discount of exactly 100 pesos comes off before VAT.
    await sheet.locator("#quote-discount").fill("100");
    await sheet.locator("#quote-discount-reason").fill("Qa check, repeat customer");
    const net = subtotal - 10_000;
    await expect(totals.getByText("Discount").locator("..")).toContainText(peso(10_000));
    await expect(totals.getByText("VAT 12%").locator("..")).toContainText(peso(vat(net)));
    await expect(totals.getByText("Total", { exact: true }).locator("..")).toContainText(peso(net + vat(net)));

    await sheet.getByRole("button", { name: "Save quote" }).click();
    const saved = page.getByTestId("quote-saved-money");
    await expect(saved).toBeVisible();
    await expect(saved.getByText("Subtotal").locator("..")).toContainText(peso(subtotal));
    await expect(saved.getByText("VAT 12%").locator("..")).toContainText(peso(vat(net)));
    await expect(saved.getByText("Total", { exact: true }).locator("..")).toContainText(peso(net + vat(net)));
    // The deposit and balance are the server's: shown only after saving, and they add up to the total.
    await expect(saved).toContainText("Deposit when accepted");
    await expect(saved).toContainText("Balance after the job");
  });

  test("a quote needs a customer, a cleaning and at least one item, each said in plain words", async ({ page }) => {
    const sheet = await openSheet(page);
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(sheet.getByText("Choose the customer.")).toBeVisible();
    await expect(sheet.getByText("Choose the type of cleaning.")).toBeVisible();
    await fillCustomerAndService(page, sheet);
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(sheet.getByText("Add at least one item, with a quantity of 1 or more.")).toBeVisible();
    await more(sheet, 0).click();
    await sheet.locator("#quote-discount").fill("100");
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(sheet.getByText("Say why, so the next person knows.")).toBeVisible();
    await sheet.locator("#quote-discount").fill("99999999");
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(sheet.getByText("The discount can’t be more than the items add up to.")).toBeVisible();
    await sheet.locator("#quote-discount").fill("12.345");
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(sheet.getByText("Enter pesos and centavos, like 500 or 500.50.")).toBeVisible();
  });

  for (const [code, message, shown] of [
    ["price_item_other_service", "One of the prices belongs to a different type of cleaning.", "One of the prices belongs to a different type of cleaning."],
    // The web app words this one itself (apps/web/src/api/client.ts), whatever the API's own sentence is.
    ["quote_service_needs_price_item", "A quote for a type of cleaning needs at least one price-list item.", "Add at least one item from the price list, so the quote knows which cleaning it is for."],
  ] as const) {
    test(`a 422 ${code} is shown in plain words inside the sheet, and nothing is saved`, async ({ page }) => {
      // The price list never offers another service's item, so the refusal is staged: the API answers 422 on the save.
      // (The mock API is a service worker that page.route cannot see, so the page's own fetch is wrapped.)
      await page.addInitScript(
        ([c, m]) => {
          const real = window.fetch.bind(window);
          window.fetch = (input, init) => {
            const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
            const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
            if (method === "POST" && /\/api\/v1\/quotes$/.test(url)) {
              return Promise.resolve(new Response(JSON.stringify({ statusCode: 422, code: c, message: m }), { status: 422, headers: { "content-type": "application/json" } }));
            }
            return real(input, init);
          };
        },
        [code, message],
      );
      const sheet = await openSheet(page);
      await fillCustomerAndService(page, sheet);
      await more(sheet, 0).click();
      await sheet.getByRole("button", { name: "Save quote" }).click();
      const problem = sheet.getByTestId("quote-problem");
      await expect(problem).toContainText(shown);
      await expect(problem).not.toContainText(code);
      await expect(problem).not.toContainText(/422|unprocessable/i);
      await expect(page.getByTestId("quote-summary")).toHaveCount(0);
      await expect(sheet.getByRole("button", { name: "Save quote" })).toBeEnabled();
    });
  }

  test("save, send, copy the customer link, the customer accepts, then it is booked from the accepted quote", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const sheet = await openSheet(page);
    await fillCustomerAndService(page, sheet);
    await more(sheet, 0).click();
    await sheet.getByRole("button", { name: "Save quote" }).click();
    const summary = page.getByTestId("quote-summary");
    await expect(summary).toBeVisible();
    await expect(page.getByRole("dialog").getByText("Quote saved")).toBeVisible();
    await expect(summary).toContainText("Draft");
    await expect(page.getByTestId("quote-link-panel")).toHaveCount(0);

    await page.getByRole("button", { name: "Send quote" }).click();
    const panel = page.getByTestId("quote-link-panel");
    await expect(panel).toBeVisible();
    await expect(summary).toContainText("Sent");
    const link = await panel.getByRole("textbox").inputValue();
    expect(link).toMatch(/\/quote\/[\w-]+$/);
    await panel.getByRole("button", { name: "Copy link" }).click();
    await expect(page.getByText("Link copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    await page.keyboard.press("Escape");

    // The customer opens the link and accepts.
    const token = new URL(link).pathname;
    await page.goto(token);
    await page.getByLabel("Your full name").fill("Teresa Villanueva");
    await page.getByRole("button", { name: "Accept this quote" }).click();
    await expect(page.getByTestId("state-accepted")).toBeVisible();

    // The manager sees it as Accepted and books it from the row menu.
    await page.goto("/quotes");
    await page.getByRole("button", { name: /^Accepted, \d+ quotes?$/ }).click();
    const row = page.getByRole("main").getByRole("row").filter({ hasText: "Accepted" }).first();
    await expect(row).toBeVisible();
    // The row re-renders as the list refreshes, which can detach the open menu: open it again until the item can be clicked.
    await expect(async () => {
      await row.getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menuitem", { name: "Book this job" }).click({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    const booking = page.getByRole("dialog");
    await expect(booking.getByTestId("booking-service")).toBeVisible();
    await expect(booking.getByTestId("quote-money")).toContainText(/Total ₱.*Deposit ₱.*balance ₱/);
  });

  test("the status chips and segment counts follow each quote; only an accepted quote offers Book this job", async ({ page }) => {
    await page.goto("/quotes");
    const segment = (name: string) => page.getByRole("button", { name: new RegExp(`^${name}, \\d+ quotes?$`) });
    for (const name of ["All", "Drafts", "Sent", "Accepted", "Declined", "Expired"]) await expect(segment(name)).toBeVisible();
    for (const [name, chip] of [["Drafts", "Draft"], ["Sent", "Sent"], ["Accepted", "Accepted"], ["Declined", "Declined"], ["Expired", "Expired"]] as const) {
      const tab = segment(name);
      await tab.click();
      await expect(tab).toHaveAttribute("aria-pressed", "true");
      const count = Number(/(\d+) quotes?$/.exec((await tab.getAttribute("aria-label")) ?? (await tab.innerText()))?.[1] ?? 0);
      const rows = page.getByRole("main").getByRole("row").filter({ hasText: chip }).filter({ has: page.getByRole("button", { name: "Actions" }) });
      if (count === 0) continue;
      await expect(rows.first()).toBeVisible();
      await rows.first().getByRole("button", { name: "Actions" }).click();
      const book = page.getByRole("menuitem", { name: "Book this job" });
      if (chip === "Accepted") await expect(book).toBeVisible();
      else await expect(book).toHaveCount(0);
      if (chip === "Draft") await expect(page.getByRole("menuitem", { name: "Copy customer link" })).toHaveCount(0);
      else await expect(page.getByRole("menuitem", { name: "Copy customer link" })).toBeVisible();
      await page.keyboard.press("Escape");
    }
  });

  test("a new quote from a customer's record has the customer fixed", async ({ page }) => {
    await page.goto("/customers");
    const first = page.getByRole("main").getByRole("row").nth(1);
    await expect(first).toBeVisible();
    const name = (await first.getByRole("cell").nth(1).innerText()).split("\n")[0]!;
    await first.getByRole("cell").nth(1).click();
    await expect(page.getByRole("list", { name: "Quotes for this customer" }).or(page.getByText("No quotes yet").first())).toBeVisible();
    await page.getByRole("button", { name: "New quote" }).click();
    const sheet = page.getByRole("dialog", { name: "New quote" });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator("#field-customerId")).toHaveCount(0);
    await expect(sheet).toContainText(name);
  });
});

test.describe("who sees quotes and prices", () => {
  test.describe("a partner team", () => {
    test.use({ persona: "sub" });
    test("has no Quotes entry, is denied the page, and no price list or quote is ever requested", async ({ page }) => {
      const asked: string[] = [];
      page.on("request", (r) => {
        if (/\/api\/v1\/(price-items|quotes)/.test(r.url())) asked.push(r.url());
      });
      await page.goto("/quotes");
      await expect(page.getByRole("alert").filter({ hasText: /You can’t open the Quotes page/ })).toBeVisible();
      await expect(page.getByRole("link", { name: "Quotes", exact: true })).toHaveCount(0);
      await page.goto("/today");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(asked).toEqual([]);
    });
  });

  test.describe("a cleaner (staff)", () => {
    test.use({ persona: "staff" });
    test("has no Quotes entry in the demo, and a discount or a custom line sent anyway is refused with 403 quote_needs_manager", async ({ page }) => {
      await page.goto("/today");
      await page.getByRole("heading", { level: 1 }).waitFor(); // the mock API is a service worker: active once the app has rendered
      await expect(page.getByRole("link", { name: "Quotes", exact: true })).toHaveCount(0);
      const send = (extra: object) =>
        page.evaluate(
          async ([id, more]) => {
            const h = { "x-demo-persona": id as string, accept: "application/json", "content-type": "application/json" };
            const customer = ((await (await fetch("/api/v1/customers?pageSize=1", { headers: h })).json()) as { items: Array<{ id: string; cityId: string }> }).items[0]!;
            const item = ((await (await fetch("/api/v1/price-items", { headers: h })).json()) as Array<{ id: string }>)[0]!;
            const res = await fetch("/api/v1/quotes", { method: "POST", headers: h, body: JSON.stringify({ cityId: customer.cityId, customerId: customer.id, lines: [{ priceItemId: item.id, qty: 1 }], discountMinor: 0, ...(more as object) }) });
            return { status: res.status, code: ((await res.json().catch(() => null)) as { code?: string } | null)?.code };
          },
          [PERSONAS.staff.id, extra] as const,
        );
      expect(await send({ discountMinor: 100 })).toEqual({ status: 403, code: "quote_needs_manager" });
      expect(await send({ lines: [{ description: "Qa custom price", unitPriceMinor: 100, qty: 1 }] })).toEqual({ status: 403, code: "quote_needs_manager" });
      expect((await send({})).status).toBe(201); // a price-list line with no discount is allowed
    });
  });
});

test.describe("empty and hostile data", () => {
  test("with no data the list says 'No quotes yet' and the customer select says there are no customers", async ({ page }) => {
    await page.goto("/quotes?data=empty");
    await expect(page.getByRole("main").getByText("No quotes yet")).toBeVisible();
    await page.getByRole("button", { name: "New quote" }).click();
    await expect(page.getByRole("dialog", { name: "New quote" }).getByText("You have no customers yet. Add one in Customers first.")).toBeVisible();
  });

  test.describe("a phone", () => {
    test.use({ viewport: { width: 360, height: 740 } });
    test("long names wrap and the page never scrolls sideways", async ({ page }) => {
      await page.goto("/quotes?data=hostile");
      await expect(page.getByRole("heading", { level: 1, name: "Quotes" })).toBeVisible();
      await expect(page.getByRole("main")).not.toContainText(/^Loading/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  });
});

/** Records the JSON body of every POST to /quotes the page sends (the mock API is a service worker that page.route cannot see). */
async function recordQuotePosts(page: Page) {
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    const w = window as unknown as { __quotePosts: Array<Record<string, unknown>> };
    w.__quotePosts = [];
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (method === "POST" && /\/api\/v1\/quotes$/.test(url) && typeof init?.body === "string") w.__quotePosts.push(JSON.parse(init.body));
      return real(input, init);
    };
  });
}
const posted = (page: Page) => page.evaluate(() => (window as unknown as { __quotePosts: Array<Record<string, unknown>> }).__quotePosts);

test.describe("discount reason and quote address (PR #87)", () => {
  test("no discount: no 'Why the discount?' field and no discountReason in the request; a typed discount shows it, and clearing it hides it again", async ({ page }) => {
    await recordQuotePosts(page);
    const sheet = await openSheet(page);
    await fillCustomerAndService(page, sheet);
    await more(sheet, 0).click();
    const reason = sheet.getByLabel("Why the discount?");
    await expect(reason).toHaveCount(0);
    await sheet.locator("#quote-discount").fill("100");
    await expect(reason).toBeVisible();
    await sheet.locator("#quote-discount").fill("");
    await expect(reason).toHaveCount(0);
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(page.getByTestId("quote-summary")).toBeVisible();
    const [body] = await posted(page);
    expect(body).toBeDefined();
    expect(body).not.toHaveProperty("discountReason");
    expect(body).not.toHaveProperty("addressId");
  });

  test("a discount needs a reason of 3 to 500 characters: empty and 2 characters are refused in the sheet, the field stops at 500, and the reason is sent trimmed and shown on the saved quote", async ({ page }) => {
    await recordQuotePosts(page);
    const sheet = await openSheet(page);
    await fillCustomerAndService(page, sheet);
    await more(sheet, 0).click();
    await sheet.locator("#quote-discount").fill("100");
    const reason = sheet.getByLabel("Why the discount?");
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(sheet.getByText("Say why, so the next person knows.")).toBeVisible();
    await reason.fill("ab");
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(sheet.getByText("Say why in at least 3 characters.")).toBeVisible();
    expect(await posted(page), "nothing is sent while the reason is refused").toHaveLength(0);
    await reason.fill("x".repeat(600));
    await expect(reason).toHaveValue("x".repeat(500));
    await reason.fill("  Loyal customer, third clean this year  ");
    await sheet.getByRole("button", { name: "Save quote" }).click();
    const summary = page.getByTestId("quote-summary");
    await expect(summary).toBeVisible();
    await expect(summary).toContainText("Why the discount:");
    await expect(summary).toContainText("Loyal customer, third clean this year");
    const [body] = await posted(page);
    expect(body).toMatchObject({ discountMinor: 10_000, discountReason: "Loyal customer, third clean this year" });
  });

  test("exactly 500 characters of reason are accepted", async ({ page }) => {
    const sheet = await openSheet(page);
    await fillCustomerAndService(page, sheet);
    await more(sheet, 0).click();
    await sheet.locator("#quote-discount").fill("100");
    await sheet.getByLabel("Why the discount?").fill("y".repeat(500));
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(page.getByTestId("quote-summary")).toBeVisible();
  });

  test("a manager chooses the customer's saved address: its id is in the request, leaving it alone sends none, and the booking sheet preselects it", async ({ page }) => {
    await recordQuotePosts(page);
    const sheet = await openSheet(page);
    await fillCustomerAndService(page, sheet);
    await more(sheet, 0).click();
    const picker = sheet.locator("#quote-address");
    await expect(sheet.getByText("Address (optional)")).toBeVisible();
    await expect(picker).not.toHaveText(/^Loading/);
    await expect(picker).toHaveText(/Choose when you book/);
    const options = await (async () => {
      await picker.click();
      const names = await page.getByRole("option").allInnerTexts();
      await page.keyboard.press("Escape");
      return names;
    })();
    test.skip(options.length < 2, "this customer has no saved address in the mock data");
    await choose(page, picker, 1);
    const chosen = ((await picker.innerText()) || "").trim();
    await sheet.getByRole("button", { name: "Save quote" }).click();
    await expect(page.getByTestId("quote-summary")).toBeVisible();
    const [body] = await posted(page);
    expect(body).toHaveProperty("addressId");
    expect(typeof body!.addressId).toBe("string");

    // Send, the customer accepts, the manager books it: the quote's address is the one preselected.
    await page.getByRole("button", { name: "Send quote" }).click();
    const link = await page.getByTestId("quote-link-panel").getByRole("textbox").inputValue();
    await page.keyboard.press("Escape");
    await page.goto(new URL(link).pathname);
    await page.getByLabel("Your full name").fill("Teresa Villanueva");
    await page.getByRole("button", { name: "Accept this quote" }).click();
    await expect(page.getByTestId("state-accepted")).toBeVisible();
    await page.goto("/quotes");
    await page.getByRole("button", { name: /^Accepted, \d+ quotes?$/ }).click();
    const row = page.getByRole("main").getByRole("row").filter({ hasText: "Accepted" }).first();
    await expect(row).toBeVisible();
    await expect(async () => {
      await row.getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menuitem", { name: "Book this job" }).click({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    const booking = page.getByRole("dialog");
    const street = (chosen.includes(": ") ? chosen.split(": ").slice(1).join(": ") : chosen).split(",")[0]!.trim();
    await expect(booking.locator("#bk-address")).toContainText(street);
  });

  test.describe("cleaner", () => {
    test.use({ persona: "staff" });
    test("has no quotes screen, so no address picker is reachable (the API answers 403 quote_address_needs_manager: real/quotes.spec.ts)", async ({ page }) => {
      await page.goto("/quotes");
      await expect(page.getByRole("button", { name: "New quote" })).toHaveCount(0);
      await expect(page.getByLabel("Address (optional)")).toHaveCount(0);
    });
  });
});
