/**
 * Phase 4a invoice screens on the mock API: the summary tiles, tabs, search and paging, overdue first, making an invoice from a finished
 * job (three ways), sending, voiding, the customer's printed copy, the phone width and who may open the page at all.
 * The mock enforces what the real API enforces (`apps/web/src/mocks/phase4.ts`); the real-API twin is `real/invoices.spec.ts`.
 */
import type { Locator, Page } from "@playwright/test";
import { computeInvoiceTotals, INVOICE_VOID_REASON_MIN } from "../fixtures/shared";
import { aScheduledJob, allInvoices, call, type InvoiceRow, peso, prepareDoneJobs, voidOne } from "../fixtures/invoices-mock";
import { PERSONAS } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

const main = (page: Page) => page.getByRole("main");
const tab = (page: Page, label: string, count?: number) => main(page).getByRole("button", { name: count === undefined ? new RegExp(`^${label}, \\d+ invoices?$`) : new RegExp(`^${label}, ${count} invoices?$`) });
const tiles = (page: Page) => page.getByRole("region", { name: "Invoices at a glance" });
const rows = (page: Page) => main(page).getByRole("list", { name: "Invoices" }).getByRole("listitem");
/** The count a tab announces ("Overdue, 13 invoices"), read from its screen-reader text. */
const countOf = async (t: Locator) => Number(/, (\d+) invoices?/.exec((await t.textContent()) ?? "")?.[1]);

async function openList(page: Page, query = "") {
  await page.goto(`/invoices${query}`);
  await expect(page.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible();
  await expect(tab(page, "All")).toBeVisible();
  await expect(rows(page).first()).toBeVisible();
}

/** What a tab counts, worked out from the API rather than from the screen. */
const expected = (items: InvoiceRow[]) => ({
  all: items.length,
  draft: items.filter((i) => i.status === "DRAFT").length,
  open: items.filter((i) => i.status === "SENT" || i.status === "PART_PAID").length,
  overdue: items.filter((i) => i.isOverdue).length,
  paid: items.filter((i) => i.status === "PAID").length,
  void: items.filter((i) => i.status === "VOID").length,
});

test.describe("the list: tiles, tabs, search, paging, overdue first", () => {
  test("every tab count equals what the API holds, and the page range says how many there are", async ({ page }) => {
    await openList(page);
    const { items } = await allInvoices(page);
    const want = expected(items);
    expect(want.overdue, "the demo data has overdue invoices").toBeGreaterThan(0);
    expect(want.draft, "the demo data has drafts").toBeGreaterThan(0);
    for (const [label, n] of [["All", want.all], ["Drafts", want.draft], ["Waiting", want.open], ["Overdue", want.overdue], ["Paid", want.paid], ["Void", want.void]] as const) {
      await expect(tab(page, label, n), `${label} tab count`).toBeVisible();
    }
    await expect(main(page).getByText(`1 to 8 of ${want.all} invoices`)).toBeVisible();
  });

  for (const [tile, tabLabel, title, pick] of [
    ["Overdue", "Overdue", "Overdue", (e: ReturnType<typeof expected>) => e.overdue],
    ["Waiting for payment", "Waiting", "Waiting for payment", null],
    ["Drafts", "Drafts", "Drafts, not sent yet", (e: ReturnType<typeof expected>) => e.draft],
    ["Paid, last 30 days", "Paid", "Paid", null],
  ] as const) {
    test(`the "${tile}" tile opens the "${tabLabel}" tab`, async ({ page }) => {
      await openList(page);
      const { items } = await allInvoices(page);
      const want = expected(items);
      await tiles(page).getByRole("button", { name: new RegExp(`^${tile}`) }).click();
      const pressed = tab(page, tabLabel);
      await expect(pressed).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("heading", { level: 2, name: title })).toBeVisible();
      const n = await countOf(pressed);
      if (pick) expect(n).toBe(pick(want));
      await expect(main(page).getByText(new RegExp(`^1 to ${Math.min(8, n)} of ${n} invoices$`))).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`seg=`));
    });
  }

  test("the Overdue tile count equals the number of overdue invoices and every row on the Overdue tab says how late it is", async ({ page }) => {
    await openList(page);
    const { items } = await allInvoices(page);
    const n = items.filter((i) => i.isOverdue).length;
    const tile = tiles(page).getByRole("button", { name: /^Overdue/ });
    await expect(tile.getByText(String(n), { exact: true })).toBeVisible();
    await tile.click();
    const shown = await rows(page).count();
    expect(shown).toBe(Math.min(8, n));
    for (const r of await rows(page).all()) await expect(r.getByRole("button")).toHaveAccessibleName(/\d+ days? late/);
  });

  test("the Drafts and Void tabs show only drafts and only voided invoices", async ({ page }) => {
    await openList(page);
    await tab(page, "Drafts").click();
    await expect(tab(page, "Drafts")).toHaveAttribute("aria-pressed", "true");
    for (const r of await rows(page).all()) await expect(r.getByRole("button")).toHaveAccessibleName(/Not sent yet/);
    // The demo seed has no voided invoice: void one, as a manager would, and look at the Void tab.
    const voided = await voidOne(page);
    await page.reload();
    await expect(tab(page, "Void", 1)).toBeVisible();
    await tab(page, "Void").click();
    await expect(tab(page, "Void")).toHaveAttribute("aria-pressed", "true");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first().getByRole("button")).toHaveAccessibleName(new RegExp(`${voided.number}.*Voided`));
  });

  test("search finds one invoice by number, by customer and by job reference; nothing found says so and Clear filters brings the list back", async ({ page }) => {
    await openList(page);
    const { items } = await allInvoices(page);
    const target = items.find((i) => i.jobReference && items.filter((x) => x.jobReference === i.jobReference).length === 1)!;
    const search = page.getByRole("searchbox", { name: /Search by number, name or job/ });

    await search.fill(target.number);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first().getByRole("button")).toHaveAccessibleName(new RegExp(target.number));

    await search.fill(target.jobReference!);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first().getByRole("button")).toHaveAccessibleName(new RegExp(target.number));

    const byName = items.filter((i) => i.customerName === target.customerName).length;
    await search.fill(target.customerName);
    await expect(rows(page)).toHaveCount(Math.min(8, byName));

    await search.fill("zzz-no-such-invoice");
    await expect(main(page).getByText("No invoices match")).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
    await page.getByRole("button", { name: /^Clear filters \(1\)$/ }).click();
    await expect(search).toHaveValue("");
    await expect(rows(page).first()).toBeVisible();
    await expect(tab(page, "All", items.length)).toBeVisible();
  });

  test("paging: 8 to a page, the range and the open page follow the pager, and the last page holds the remainder", async ({ page }) => {
    await openList(page);
    const { items } = await allInvoices(page);
    const total = items.length;
    const pages = Math.ceil(total / 8);
    expect(pages, "the demo data fills several pages").toBeGreaterThan(2);
    await expect(rows(page)).toHaveCount(8);
    const first = await rows(page).first().innerText();

    await page.getByRole("button", { name: "Page 2" }).click();
    await expect(page.getByRole("button", { name: "Page 2" })).toHaveAttribute("aria-current", "page");
    await expect(main(page).getByText(`9 to 16 of ${total} invoices`)).toBeVisible();
    await expect(rows(page).first()).not.toHaveText(first);

    await page.getByRole("button", { name: "Next page" }).click();
    await expect(main(page).getByText(`17 to 24 of ${total} invoices`)).toBeVisible();
    await page.getByRole("button", { name: "Previous page" }).click();
    await expect(main(page).getByText(`9 to 16 of ${total} invoices`)).toBeVisible();

    await page.getByRole("button", { name: `Page ${pages}` }).click();
    await expect(main(page).getByText(`${(pages - 1) * 8 + 1} to ${total} of ${total} invoices`)).toBeVisible();
    await expect(rows(page)).toHaveCount(total - (pages - 1) * 8);
  });

  test("overdue invoices come first on the All tab, and a part-paid row shows how much is paid", async ({ page }) => {
    await openList(page);
    const { items } = await allInvoices(page);
    const overdue = items.filter((i) => i.isOverdue).length;
    expect(overdue).toBeGreaterThan(0);
    const names = await rows(page).evaluateAll((els) => els.map((el) => (el.querySelector("[data-invoice-row]")?.textContent ?? "").trim()));
    const late = names.map((n) => /\d+ days? late/.test(n));
    const firstOk = late.indexOf(false);
    expect(late.slice(0, Math.min(8, overdue)).every(Boolean), `the first ${Math.min(8, overdue)} rows are all overdue: ${names.join(" | ")}`).toBe(true);
    // Once an on-time row appears, no overdue row follows it on this page.
    if (firstOk >= 0) expect(late.slice(firstOk).some(Boolean)).toBe(false);
    // A part-paid invoice says how much is paid in words and with a bar.
    const part = items.find((i) => i.status === "PART_PAID")!;
    await page.getByRole("searchbox", { name: /Search by number, name or job/ }).fill(part.number);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first().getByRole("button")).toHaveAccessibleName(/· ₱[\d,.]+ paid/);
    await expect(rows(page).first().getByLabel(/^\d+% paid$/)).toBeVisible();
  });
});

test.describe("the polished list (search box, rows, summary)", () => {
  test("the search box says 'Search invoices…' and keeps its accessible name; a search with no hit says 'No invoices match', never 'No invoices yet'", async ({ page }) => {
    await openList(page);
    const box = page.getByRole("searchbox", { name: "Search by number, name or job" });
    await expect(box).toHaveAttribute("placeholder", "Search invoices…");
    await expect(box).toHaveAttribute("maxlength", "100");
    await box.fill("zzz-no-such-invoice");
    await expect(main(page).getByText("No invoices match")).toBeVisible();
    await expect(main(page).getByText("No invoices yet")).toHaveCount(0);
  });

  test("an overdue row says how late it is and the status it had before, but not the word Overdue, and no row has an avatar", async ({ page }) => {
    await openList(page);
    await tiles(page).getByRole("button", { name: /^Overdue/ }).click();
    await expect(rows(page).first()).toBeVisible();
    for (const r of await rows(page).all()) {
      const name = (await r.getByRole("button").getAttribute("aria-label")) ?? (await r.getByRole("button").innerText());
      await expect(r.getByRole("button")).toHaveAccessibleName(/\d+ days? late/);
      await expect(r.getByRole("button")).toHaveAccessibleName(/Sent|Part paid/);
      expect(name).not.toMatch(/Overdue/);
      await expect(r.getByRole("img")).toHaveCount(await r.getByLabel(/% paid$/).count());
    }
  });

  test("the summary shows an amount in every cell, and only Overdue keeps a count", async ({ page }) => {
    await openList(page);
    const { items } = await allInvoices(page);
    const overdue = items.filter((i) => i.isOverdue).length;
    const cells = tiles(page).getByRole("button");
    await expect(cells).toHaveCount(4);
    for (const c of await cells.all()) await expect(c).toContainText(/₱\s?[\d,.]+|Nothing/);
    await expect(tiles(page).getByRole("button", { name: /^Overdue/ }).getByText(String(overdue), { exact: true })).toBeVisible();
  });
});

test.describe("no coloured side stripe on overdue rows", () => {
  test("no row or its contents draws a left or right border, so an overdue invoice is told by its words, not a stripe", async ({ page }) => {
    await openList(page);
    await tiles(page).getByRole("button", { name: /^Overdue/ }).click();
    await expect(rows(page).first().getByRole("button")).toHaveAccessibleName(/\d+ days? late/);
    const stripes = await rows(page).evaluateAll((els) =>
      els.flatMap((li) =>
        [li, ...li.querySelectorAll("*")].flatMap((el) => {
          const s = getComputedStyle(el);
          const bad: string[] = [];
          for (const side of ["Left", "Right", "InlineStart", "InlineEnd"] as const) {
            const w = Number.parseFloat(s[`border${side}Width` as "borderLeftWidth"]);
            if (w > 0 && s[`border${side}Style` as "borderLeftStyle"] !== "none") bad.push(`${el.tagName} border-${side} ${w}px`);
          }
          const r = el.getBoundingClientRect();
          const p = li.getBoundingClientRect();
          // A narrow, tall, absolutely positioned filled bar on the row's edge is a stripe too.
          if (s.position === "absolute" && r.width > 0 && r.width <= 6 && r.height >= 12 && Math.abs(r.left - p.left) <= 8 && s.backgroundColor !== "rgba(0, 0, 0, 0)") bad.push(`${el.tagName} edge bar ${Math.round(r.width)}px`);
          return bad;
        }),
      ),
    );
    expect(stripes).toEqual([]);
  });
});

test.describe("making an invoice from a finished job", () => {
  test("a quoted job: one click makes a draft that copies the quote, deposit included, and opens it", async ({ page }) => {
    const jobs = await prepareDoneJobs(page);
    const quotes = await call<{ items?: Array<{ id: string; totalMinor: number; subtotalMinor: number; taxMinor: number; discountMinor: number; discountReason: string | null; depositMinor: number }> } | Array<never>>(page, "GET", "/api/v1/quotes?pageSize=100", "admin");
    const list = (Array.isArray(quotes.body) ? quotes.body : (quotes.body as { items: never[] }).items) as Array<{ id: string; totalMinor: number; subtotalMinor: number; taxMinor: number; discountMinor: number; discountReason: string | null; depositMinor: number }>;
    const quote = list.find((q) => q.id === "quote-3")!;
    expect(quote.discountMinor, "the quote has a discount").toBeGreaterThan(0);

    await page.goto(`/jobs?open=${jobs.quoted.id}`);
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: "Create invoice" })).toBeVisible();
    await sheet.getByRole("button", { name: "Create invoice" }).click();

    await expect(page).toHaveURL(/\/invoices\?open=/);
    await expect(page.getByText(/^INV-\d{6} saved as a draft$/)).toBeVisible();
    const made = (await call<{ items: Array<InvoiceRow & { id: string }> }>(page, "GET", `/api/v1/invoices?jobId=${jobs.quoted.id}`, "admin")).body.items.find((i) => i.status === "DRAFT")!;
    const detail = (await call<Record<string, number | string | null>>(page, "GET", `/api/v1/invoices/${made.id}`, "admin")).body;
    expect(detail).toMatchObject({ quoteId: "quote-3", subtotalMinor: quote.subtotalMinor, discountMinor: quote.discountMinor, taxMinor: quote.taxMinor, totalMinor: quote.totalMinor, discountReason: quote.discountReason, paidMinor: quote.depositMinor, amountDueMinor: quote.totalMinor - quote.depositMinor });

    const totals = main(page).getByRole("list", { name: "Invoice totals" }).or(main(page).locator("dl[aria-label='Invoice totals']"));
    await expect(totals.getByText(peso(quote.totalMinor), { exact: true }).first()).toBeVisible();
    await expect(main(page).getByText("Why the discount:")).toBeVisible();
    await expect(main(page).getByText("Deposit", { exact: true }).first()).toBeVisible();
  });

  test("a job with no quote opens the editor, shows live totals from the shared rule, and saves a draft with the discount reason", async ({ page }) => {
    const jobs = await prepareDoneJobs(page);
    await page.goto(`/jobs?open=${jobs.plain.id}`);
    await page.getByRole("dialog").getByRole("button", { name: "Create invoice" }).click();
    const sheet = page.getByRole("dialog", { name: "Create invoice" });
    await expect(sheet).toBeVisible();

    // Saving with nothing chosen is refused in the sheet; no invoice is made.
    await sheet.getByRole("button", { name: "Save draft" }).click();
    await expect(sheet).toBeVisible();

    const price = sheet.getByRole("list", { name: "Price list" }).getByRole("listitem").first();
    const unit = Math.round(Number(/₱([\d,]+\.\d{2}) each/.exec(await price.innerText())![1]!.replace(/,/g, "")) * 100);
    await price.getByRole("button", { name: /^One more, Quantity of / }).click();
    await sheet.getByRole("button", { name: "Add a charge" }).click();
    await sheet.getByLabel("What is it for?").fill("Qa extra: balcony glass");
    await sheet.getByLabel("Price each").fill("500");
    await sheet.getByLabel("Discount (optional)").fill("100");

    // A discount asks for its reason before it saves.
    await sheet.getByRole("button", { name: "Save draft" }).click();
    await expect(sheet.getByText(/discount needs a reason|Say why|reason/i).first()).toBeVisible();
    await sheet.getByLabel("Why the discount?").fill("Loyal customer, qa fixture");

    const want = computeInvoiceTotals({ lines: [{ quantity: 1, unitPriceMinor: unit }, { quantity: 1, unitPriceMinor: 50_000 }], discountMinor: 10_000 });
    const live = sheet.getByTestId("invoice-totals");
    await expect(live.getByText(peso(want.totalMinor), { exact: true })).toBeVisible();
    await expect(live.getByText(peso(want.taxMinor), { exact: true })).toBeVisible();

    await sheet.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(/\/invoices\?open=/);
    const made = (await call<{ items: Array<{ id: string }> }>(page, "GET", `/api/v1/invoices?jobId=${jobs.plain.id}`, "admin")).body.items[0]!;
    const detail = (await call<Record<string, unknown>>(page, "GET", `/api/v1/invoices/${made.id}`, "admin")).body;
    expect(detail).toMatchObject({ status: "DRAFT", subtotalMinor: want.subtotalMinor, discountMinor: 10_000, taxMinor: want.taxMinor, totalMinor: want.totalMinor, discountReason: "Loyal customer, qa fixture", paidMinor: 0 });
  });

  test("a job that already has an invoice shows Open INV-... and that link opens it", async ({ page }) => {
    const jobs = await prepareDoneJobs(page);
    await page.goto(`/jobs?open=${jobs.invoiced.id}`);
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: "Create invoice" })).toHaveCount(0);
    await sheet.getByRole("link", { name: `Open ${jobs.invoiced.invoiceNumber}` }).click();
    await expect(page).toHaveURL(new RegExp(`/invoices\\?open=${jobs.invoiced.invoiceId}$`));
    await expect(main(page).getByRole("heading", { level: 2, name: jobs.invoiced.invoiceNumber })).toBeVisible();
  });

  test("a job that is not finished has no Create invoice button", async ({ page }) => {
    await page.goto("/jobs");
    await expect(page.getByRole("heading", { level: 1, name: "Jobs" })).toBeVisible();
    const scheduled = await aScheduledJob(page);
    await page.goto(`/jobs?open=${scheduled.id}`);
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Close" }).first()).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Create invoice" })).toHaveCount(0);
    await expect(page.getByRole("dialog").getByRole("link", { name: /^Open INV-/ })).toHaveCount(0);
  });

  test("the API refuses the same rules the screen relies on: not finished is 409, no quote and no lines is 422, a second invoice is 409 with its number", async ({ page }) => {
    const jobs = await prepareDoneJobs(page);
    const scheduled = await aScheduledJob(page);
    expect((await call(page, "POST", "/api/v1/invoices", "admin", { jobId: scheduled.id })).body).toMatchObject({ code: "job_not_done" });
    expect((await call(page, "POST", "/api/v1/invoices", "admin", { jobId: jobs.plain.id })).body).toMatchObject({ code: "job_has_no_quote" });
    expect((await call(page, "POST", "/api/v1/invoices", "admin", { jobId: jobs.invoiced.id })).body).toMatchObject({ status: 409, code: "job_has_invoice", invoiceId: jobs.invoiced.invoiceId, invoiceNumber: jobs.invoiced.invoiceNumber });
  });
});

test.describe("sending an invoice", () => {
  async function openDraft(page: Page) {
    await page.goto("/dashboard");
    const { items } = await allInvoices(page);
    const draft = items.find((i) => i.status === "DRAFT" && i.paidMinor === 0)!;
    await openList(page, `?open=${draft.id}`);
    await expect(main(page).getByRole("heading", { level: 2, name: draft.number })).toBeVisible();
    return draft;
  }

  test("0 days: the invoice becomes Sent, due on the day it was sent, the dialog says nothing is emailed, and it can't be sent again", async ({ page }) => {
    const draft = await openDraft(page);
    await main(page).getByRole("button", { name: "Send invoice" }).click();
    const dialog = page.getByRole("dialog", { name: new RegExp(`^Send ${draft.number}\\?`) });
    await expect(dialog).toContainText("Nothing is emailed from here");
    await expect(dialog).toContainText("can’t be changed");
    await dialog.getByRole("button", { name: "On receipt" }).click();
    await expect(dialog.getByLabel("Customer has this many days to pay")).toHaveValue("0");
    await expect(dialog).toContainText("Due on receipt, so it is due today.");
    await dialog.getByRole("button", { name: "Send invoice" }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByText(`${draft.number} marked as sent`)).toBeVisible();
    await expect(main(page).getByRole("button", { name: "Send invoice" })).toHaveCount(0);
    const sent = (await call<{ status: string; issuedAt: string; dueAt: string }>(page, "GET", `/api/v1/invoices/${draft.id}`, "admin")).body;
    expect(sent.status).toBe("SENT");
    expect(Date.parse(sent.dueAt)).toBe(Date.parse(sent.issuedAt));
    const dates = main(page).getByRole("term").filter({ hasText: /^(Sent|Due)$/ });
    await expect(dates).toHaveCount(2);
    expect(await main(page).locator("dt:text-is('Sent') + dd").innerText()).toBe(await main(page).locator("dt:text-is('Due') + dd").innerText());

    // A second send is refused with the plain text, and the invoice stays as it is.
    const again = await call<{ status: number; code: string; detail: string; invoiceStatus: string }>(page, "POST", `/api/v1/invoices/${draft.id}/send`, "admin", {});
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: "invoice_invalid_transition", detail: "This invoice was already sent or voided.", invoiceStatus: "SENT" });
  });

  test("the due date takes 0 to 90 days: 91 and text are refused in the dialog, 90 is accepted", async ({ page }) => {
    const draft = await openDraft(page);
    await main(page).getByRole("button", { name: "Send invoice" }).click();
    const dialog = page.getByRole("dialog", { name: new RegExp(`^Send ${draft.number}\\?`) });
    const days = dialog.getByLabel("Customer has this many days to pay");
    for (const [text, message] of [["91", "Choose 0 to 90 days."], ["abc", "Enter whole days, from 0 to 90."], ["", "Enter whole days, from 0 to 90."]] as const) {
      await days.fill(text);
      await dialog.getByRole("button", { name: "Send invoice" }).click();
      await expect(dialog.getByText(message)).toBeVisible();
      await expect(dialog).toBeVisible();
    }
    await days.fill("90");
    await dialog.getByRole("button", { name: "Send invoice" }).click();
    await expect(dialog).toBeHidden();
    const sent = (await call<{ status: string; issuedAt: string; dueAt: string }>(page, "GET", `/api/v1/invoices/${draft.id}`, "admin")).body;
    expect(sent.status).toBe("SENT");
    expect((Date.parse(sent.dueAt) - Date.parse(sent.issuedAt)) / 86_400_000).toBe(90);
  });

  test("sending a draft that already carries a deposit makes it Part paid", async ({ page }) => {
    const jobs = await prepareDoneJobs(page);
    await page.goto(`/jobs?open=${jobs.quoted.id}`);
    await page.getByRole("dialog").getByRole("button", { name: "Create invoice" }).click();
    await expect(page).toHaveURL(/\/invoices\?open=/);
    await main(page).getByRole("button", { name: "Send invoice" }).click();
    const dialog = page.getByRole("dialog", { name: /^Send INV-/ });
    await dialog.getByRole("button", { name: "Send invoice" }).click();
    await expect(dialog).toBeHidden();
    await expect(main(page).getByText("Part paid").first()).toBeVisible();
  });
});

test.describe("voiding an invoice", () => {
  test("a reason is needed: 2 characters are refused, 3 are accepted, the invoice is Void and the Void tab count goes up", async ({ page }) => {
    await page.goto("/dashboard");
    const { items } = await allInvoices(page);
    const sent = items.find((i) => i.status === "SENT" && i.paidMinor === 0)!;
    await openList(page, `?open=${sent.id}`);
    const voidTab = tab(page, "Void");
    const before = await countOf(voidTab);

    await main(page).getByRole("button", { name: "Void this invoice" }).click();
    const dialog = page.getByRole("dialog", { name: new RegExp(`^Void ${sent.number}\\?`) });
    const reason = dialog.getByLabel("Why is it being voided?");
    await reason.fill("ab");
    await dialog.getByRole("button", { name: "Void invoice" }).click();
    await expect(dialog.getByText(`Say why in at least ${INVOICE_VOID_REASON_MIN} characters.`)).toBeVisible();
    await expect(dialog).toBeVisible();
    await reason.fill("Wrong customer");
    await dialog.getByRole("button", { name: "Void invoice" }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByText(`${sent.number} voided`)).toBeVisible();
    await expect(tab(page, "Void", before + 1)).toBeVisible();
    await expect(main(page).getByText("Nothing, it is void")).toBeVisible();
    // The reason stays on record for the team, and a voided invoice can't be voided or sent again.
    await expect(main(page).getByText("Wrong customer")).toBeVisible();
    await expect(main(page).getByRole("button", { name: "Void this invoice" })).toHaveCount(0);
    await expect(main(page).getByRole("button", { name: "Send invoice" })).toHaveCount(0);
  });

  test("once money was received the button is disabled and says why, and the API refuses too", async ({ page }) => {
    await page.goto("/dashboard");
    const { items } = await allInvoices(page);
    const part = items.find((i) => i.status === "PART_PAID")!;
    await openList(page, `?open=${part.id}`);
    const button = main(page).getByRole("button", { name: "Void this invoice" });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAccessibleDescription("Money was received on this invoice. Refund it before voiding.");
    await expect(main(page).getByText("Money was received on this invoice. Refund it before voiding.")).toBeVisible();
    const refused = await call<{ code: string }>(page, "POST", `/api/v1/invoices/${part.id}/void`, "admin", { reason: "Wrong customer" });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("invoice_has_payments");
  });

  test("after a void the job can be invoiced again, with a new number", async ({ page }) => {
    const jobs = await prepareDoneJobs(page);
    const made = await call<{ id: string; number: string }>(page, "POST", "/api/v1/invoices", "admin", { jobId: jobs.plain.id, lines: [{ description: "Qa first try", unitPriceMinor: 100_000, qty: 1 }] });
    expect(made.status).toBe(201);
    expect((await call(page, "POST", `/api/v1/invoices/${made.body.id}/void`, "admin", { reason: "Typed the wrong amount" })).status).toBe(200);
    await page.goto(`/jobs?open=${jobs.plain.id}`);
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText(`${made.body.number} was voided. You can make a new one.`)).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Create invoice" })).toBeVisible();
    const again = await call<{ number: string }>(page, "POST", "/api/v1/invoices", "admin", { jobId: jobs.plain.id, lines: [{ description: "Qa second try", unitPriceMinor: 100_000, qty: 1 }] });
    expect(again.status).toBe(201);
    expect(again.body.number).not.toBe(made.body.number);
  });
});

test.describe("the customer's printed copy", () => {
  test("it shows the figures and leaves out the discount reason; the team's own view keeps it", async ({ page }) => {
    await page.goto("/dashboard");
    const { items } = await allInvoices(page);
    const withReason = (await Promise.all(items.filter((i) => i.status !== "VOID").slice(0, 60).map((i) => call<{ id: string; number: string; discountMinor: number; discountReason: string | null; totalMinor: number }>(page, "GET", `/api/v1/invoices/${i.id}`, "admin")))).map((r) => r.body).find((d) => d.discountMinor > 0 && d.discountReason)!;
    await openList(page, `?open=${withReason.id}`);
    await expect(main(page).getByText("Why the discount:")).toBeVisible();
    await expect(main(page).getByText(withReason.discountReason!, { exact: false }).first()).toBeVisible();

    await main(page).getByRole("button", { name: "Preview and print" }).click();
    const dialog = page.getByRole("dialog", { name: "Preview" });
    const paper = dialog.getByRole("article", { name: `Invoice ${withReason.number}` });
    await expect(paper).toBeVisible();
    await expect(paper).toContainText(peso(withReason.totalMinor));
    await expect(paper.getByText("Discount")).toBeVisible();
    await expect(paper).not.toContainText(withReason.discountReason!);
    await expect(paper).not.toContainText(/Why the discount|reason/i);
  });

  test("a voided invoice's copy says nothing is due and does not carry the void reason", async ({ page }) => {
    await page.goto("/dashboard");
    const voided = await voidOne(page, "Customer moved the date, qa void reason");
    const detail = (await call<{ voidReason: string }>(page, "GET", `/api/v1/invoices/${voided.id}`, "admin")).body;
    expect(detail.voidReason).toBe("Customer moved the date, qa void reason");
    await openList(page, `?open=${voided.id}`);
    // The team's own view shows the reason on the timeline.
    await expect(main(page).getByText(detail.voidReason)).toBeVisible();
    await main(page).getByRole("button", { name: "Preview and print" }).click();
    const paper = page.getByRole("dialog", { name: "Preview" }).getByRole("article", { name: `Invoice ${voided.number}` });
    await expect(paper).toBeVisible();
    await expect(paper.getByText("Nothing, it is void")).toBeVisible();
    await expect(paper).not.toContainText(detail.voidReason);
  });
});

test.describe("phone width (360px)", () => {
  test.use({ viewport: { width: 360, height: 800 } });
  const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  for (const data of ["normal", "hostile"] as const) {
    test(`${data} data: the list, the sheet and the preview never scroll sideways`, async ({ page }) => {
      await page.goto(`/invoices?data=${data}`);
      await expect(rows(page).first()).toBeVisible();
      expect(await noSideways(page), "list").toBe(true);

      await rows(page).first().getByRole("button").click();
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("button", { name: "Preview and print" })).toBeVisible();
      expect(await noSideways(page), "sheet (page)").toBe(true);
      expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "sheet (itself)").toBe(true);

      await sheet.getByRole("button", { name: "Preview and print" }).click();
      const preview = page.getByRole("dialog", { name: "Preview" });
      await expect(preview.getByRole("article")).toBeVisible();
      expect(await noSideways(page), "preview (page)").toBe(true);
      expect(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "preview (itself)").toBe(true);
    });
  }

  // Was a defect (handoffs/2026-12-19-qa-to-frontend-invoice-preview-360.md), fixed by the redesign: a 21 million peso line must not widen the paper.
  test("hostile data: the preview dialog holds the paper without its own sideways scroll", async ({ page }) => {
    await page.goto("/invoices?data=hostile");
    await rows(page).first().getByRole("button").click();
    await page.getByRole("dialog").getByRole("button", { name: "Preview and print" }).click();
    const preview = page.getByRole("dialog", { name: "Preview" });
    await expect(preview.getByRole("article")).toBeVisible();
    expect(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  });

  test("the four summary buttons sit in one row of one card and each can be tapped", async ({ page }) => {
    await page.goto("/invoices");
    const t = tiles(page).getByRole("button");
    await expect(t).toHaveCount(4);
    const boxes = await Promise.all((await t.all()).map((b) => b.boundingBox()));
    expect(new Set(boxes.map((b) => Math.round(b!.y))).size).toBe(1);
    await t.nth(2).click();
    await expect(tab(page, "Drafts")).toHaveAttribute("aria-pressed", "true");
    await expect(t.nth(2)).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("who can open Invoices", () => {
  for (const persona of ["staff", "sub"] as const) {
    test.describe(PERSONAS[persona].name, () => {
      test.use({ persona });
      test("has no Invoices link, sees the no-access page on the URL, and the API says 403 to every invoice call", async ({ page }) => {
        await page.goto("/today");
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.getByRole("link", { name: /Invoices/ })).toHaveCount(0);
        await page.goto("/invoices");
        await expect(page.getByRole("alert").filter({ hasText: /You can.t open the Invoices page/ })).toBeVisible();
        const some = "00000000-0000-4000-8000-000000000001";
        for (const [method, path, body] of [["GET", "/api/v1/invoices", undefined], ["GET", `/api/v1/invoices/${some}`, undefined], ["POST", "/api/v1/invoices", { jobId: some }], ["POST", `/api/v1/invoices/${some}/send`, {}], ["POST", `/api/v1/invoices/${some}/void`, { reason: "nope" }]] as const) {
          const r = await call(page, method, path, persona, body);
          expect(r.status, `${method} ${path}`).toBe(403);
        }
      });
    });
  }

  test.describe("a city manager", () => {
    test.use({ persona: "marisol" });
    test("only has their own city's invoices, and another city's invoice id answers like an unknown one", async ({ page }) => {
      await openList(page);
      const mine = (await call<{ items: InvoiceRow[] }>(page, "GET", "/api/v1/invoices?pageSize=100", "marisol")).body.items;
      expect(mine.length).toBeGreaterThan(0);
      expect(new Set(mine.map((i) => i.cityId))).toEqual(new Set(["city-port-marisol"]));
      const theirs = (await call<{ items: InvoiceRow[] }>(page, "GET", "/api/v1/invoices?pageSize=100", "aurelia")).body.items;
      expect(theirs.some((i) => mine.some((m) => m.id === i.id))).toBe(false);
      const foreign = await call<{ code: string }>(page, "GET", `/api/v1/invoices/${theirs[0]!.id}`, "marisol");
      const unknown = await call<{ code: string }>(page, "GET", "/api/v1/invoices/inv-does-not-exist", "marisol");
      expect(foreign.status).toBe(404);
      expect(foreign.body).toEqual(unknown.body);
      for (const path of ["send", "void"] as const) expect((await call(page, "POST", `/api/v1/invoices/${theirs[0]!.id}/${path}`, "marisol", { reason: "other city" })).status).toBe(404);
      await expect(main(page).getByText(theirs[0]!.number)).toHaveCount(0);
    });
  });
});
