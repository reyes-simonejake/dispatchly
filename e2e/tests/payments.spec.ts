/**
 * Phase 4b payment screens on the mock API: demo step 7 as one story, pay link (get, copy, cancel), "Demo: customer pays", recording a
 * payment, the payments list, refunds (full, partial, waiting for the bank), disputes, "Check the books", open items, roles and city
 * scope, keyboard, axe and 360 px. The mock builds on the shared money rules; the real-API twin is `real/payments.spec.ts`.
 * Every amount on screen is compared with the data in integer centavos.
 * `test.fail` marks a known defect (handoffs/2026-12-25-qa-to-frontend-phase4b-screens.md); it turns red the day the defect is fixed.
 */
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { allInvoices, call, type InvoiceRow, peso, prepareDoneJobs } from "../fixtures/invoices-mock";
import { PERSONAS, type PersonaKey } from "../fixtures/personas";
import { expect, FIXED_NOW, test } from "../fixtures/test";

interface Payment {
  id: string;
  invoiceId: string;
  cityId: string;
  status: "PENDING" | "SUCCEEDED" | "FAILED" | "REFUNDED";
  method: "CARD" | "BANK_TRANSFER" | "CASH" | "OTHER";
  amountMinor: number;
  refundedMinor: number;
  pendingRefundMinor: number;
  pendingDisputeMinor: number;
  linkOpen: boolean;
  invoiceNumber: string;
  customerName: string;
  failureCode: string | null;
}
interface Books {
  summary: { invoiceCount: number; matched: number; open: number; mismatched: number; invoicedMinor: number; receivedMinor: number; refundedMinor: number; outstandingMinor: number; creditMinor: number };
  items: Array<{ invoiceId: string; invoiceNumber: string; cityId: string; state: string; totalMinor: number; computedPaidMinor: number; amountDueMinor: number }>;
  total: number;
}
interface Anomaly {
  id: string;
  cityId: string;
  invoiceId: string | null;
  note: string | null;
}

// Several of these reload the app and run axe; on a busy machine that is more than the 30 s default.
test.describe.configure({ timeout: 90_000 });
/** A ceiling for "the page is back after a reload", as in a11y.spec.ts: the wait still ends the moment it has. */
const loaded = expect.configure({ timeout: 30_000 });

const main = (page: Page) => page.getByRole("main");
const getPaid = (page: Page) => page.getByRole("region", { name: "Get paid" });
const paymentList = (page: Page) => main(page).getByRole("list", { name: "Payment list" });
const paymentRows = (page: Page) => paymentList(page).getByRole("listitem");
const glance = (page: Page) => page.getByRole("region", { name: "Books at a glance" });
const openItems = (page: Page) => main(page).getByRole("list", { name: "Open items" }).getByRole("listitem");
const moneyNav = (page: Page) => page.getByRole("navigation", { name: "Money screens" });

/** The default "90 days" of the books, seen from the frozen clock. */
const RANGE = "from=2026-09-09&to=2026-12-07";

const payments = async (page: Page, query = "", persona: PersonaKey = "admin") => (await call<{ items: Payment[]; total: number }>(page, "GET", `/api/v1/payments?pageSize=100${query}`, persona)).body;
const books = async (page: Page, query = "", persona: PersonaKey = "admin") => (await call<Books>(page, "GET", `/api/v1/reconciliation?${RANGE}&pageSize=100${query}`, persona)).body;
const anomalies = async (page: Page, persona: PersonaKey = "admin") => (await call<{ items: Anomaly[]; total: number }>(page, "GET", "/api/v1/reconciliation/anomalies", persona)).body;
const invoice = async (page: Page, id: string) => (await call<{ status: string; jobId: string; totalMinor: number; paidMinor: number; amountDueMinor: number }>(page, "GET", `/api/v1/invoices/${id}`, "admin")).body;

const nothingPaid = (i: InvoiceRow) => i.status === "SENT" && i.paidMinor === 0;

/** Opens a sent invoice on which nothing was paid, beside the list (1440 px). */
async function openSent(page: Page, persona: PersonaKey = "admin"): Promise<InvoiceRow> {
  await page.goto("/invoices");
  const target = (await allInvoices(page, persona)).items.find(nothingPaid)!;
  await page.goto(`/invoices?open=${target.id}`);
  await expect(main(page).getByRole("heading", { level: 2, name: target.number })).toBeVisible();
  return target;
}

/** The first row of the payments list matching `pick`, with the screen filtered to its invoice. */
async function openPayment(page: Page, pick: (p: Payment) => boolean): Promise<Payment> {
  await page.goto("/invoices/payments");
  await expect(paymentRows(page).first()).toBeVisible();
  const target = (await payments(page)).items.find(pick)!;
  await page.goto(`/invoices/payments?invoice=${target.invoiceId}`);
  await expect(paymentRows(page).first()).toContainText(target.invoiceNumber);
  return target;
}
const row = (page: Page, p: Payment) => paymentRows(page).filter({ hasText: peso(p.amountMinor) }).filter({ hasText: p.status === "FAILED" ? "Did not go through" : /Received|Refunded|Waiting/ }).first();

const plainCash = (p: Payment) => p.method === "CASH" && p.status === "SUCCEEDED" && p.refundedMinor === 0;
const plainCard = (p: Payment) => p.method === "CARD" && p.status === "SUCCEEDED" && p.refundedMinor === 0 && p.pendingDisputeMinor === 0;

async function sideways(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "no sideways scroll").toBeLessThanOrEqual(0);
  for (const dialog of await page.getByRole("dialog").all()) expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), "no sideways scroll in the dialog").toBeLessThanOrEqual(0);
}

/** Axe on the whole page once nothing is moving (a mid-fade element reads as low contrast). */
async function axe(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test.describe("demo step 7", () => {
  test("a finished job is invoiced, sent, paid by card from its link, and the books show it matched", async ({ page, context }) => {
    test.slow();
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const jobs = await prepareDoneJobs(page);

    await page.goto(`/jobs?open=${jobs.quoted.id}`);
    await page.getByRole("dialog").getByRole("button", { name: "Create invoice" }).click();
    await expect(page).toHaveURL(/\/invoices\?open=/);
    const id = new URL(page.url()).searchParams.get("open")!;
    await main(page).getByRole("button", { name: "Send invoice" }).click();
    const send = page.getByRole("dialog", { name: /^Send INV-/ });
    await send.getByRole("button", { name: "Send invoice" }).click();
    await expect(send).toBeHidden();
    const number = (await main(page).getByRole("heading", { level: 2, name: /^INV-/ }).innerText()).trim();
    const sent = await invoice(page, id);
    expect(sent.amountDueMinor).toBeGreaterThan(0);
    expect(sent.paidMinor + sent.amountDueMinor).toBe(sent.totalMinor);

    await getPaid(page).getByRole("button", { name: "Get pay link" }).click();
    await expect(getPaid(page).getByText("Pay link ready")).toBeVisible();
    await expect(getPaid(page).getByText(peso(sent.amountDueMinor), { exact: true })).toBeVisible();
    const link = await getPaid(page).getByLabel("Pay link address").inputValue();
    expect(link).toMatch(/^https:\/\/pay\.example\.test\//);
    await getPaid(page).getByRole("button", { name: "Copy" }).click();
    await expect(getPaid(page).getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

    await getPaid(page).getByRole("button", { name: "Demo: customer pays" }).click();
    await expect(getPaid(page)).toHaveCount(0);
    await expect(main(page).getByText("Paid", { exact: true }).first()).toBeVisible();
    expect(await invoice(page, id)).toMatchObject({ status: "PAID", paidMinor: sent.totalMinor, amountDueMinor: 0 });
    expect((await call<{ status: string }>(page, "GET", `/api/v1/jobs/${sent.jobId}`, "admin")).body.status).toBe("PAID");

    await main(page).getByRole("link", { name: "See these in Payments" }).click();
    const card = paymentRows(page).filter({ hasText: "Card" });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(peso(sent.amountDueMinor));
    await expect(card).toContainText("Received");

    await moneyNav(page).getByRole("link", { name: "Check the books" }).click();
    const line = main(page).getByRole("list", { name: "Checked invoices" }).getByRole("listitem").filter({ hasText: number });
    await expect(line).toContainText("Matched");
    await expect(line).toContainText(`Billed${peso(sent.totalMinor)}`);
    await expect(line).toContainText(`Received${peso(sent.totalMinor)}`);
    await expect(line).toContainText(`Still to pay${peso(0)}`);
  });
});

test.describe("pay link", () => {
  test("get, show again after moving away, keep on Escape, cancel, and the next link is a new one", async ({ page }) => {
    const inv = await openSent(page);
    const get = getPaid(page).getByRole("button", { name: "Get pay link" });
    await get.click();
    const address = getPaid(page).getByLabel("Pay link address");
    const first = await address.inputValue();
    await expect(getPaid(page).getByRole("button", { name: "Record payment" })).toHaveCount(0);

    // Coming back to the invoice, the screen says a link is out and hands the same one over.
    await moneyNav(page).getByRole("link", { name: "Payments" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Payments" })).toBeVisible();
    await page.goBack();
    await expect(getPaid(page).getByText("is out.")).toBeVisible();
    await expect(getPaid(page).getByRole("button", { name: "Record payment" })).toBeDisabled();
    await expect(getPaid(page).getByRole("button", { name: "Record payment" })).toHaveAccessibleDescription("Cancel the link before recording cash or a bank payment.");
    await getPaid(page).getByRole("button", { name: "Show the link" }).click();
    await expect(getPaid(page).getByText("Link already open")).toBeVisible();
    await expect(address).toHaveValue(first);

    const cancel = getPaid(page).getByRole("button", { name: "Cancel link" });
    await cancel.press("Enter");
    const confirm = page.getByRole("dialog", { name: "Cancel this pay link?" });
    await expect(confirm.getByRole("button", { name: "Cancel the link" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await expect(cancel).toBeFocused();
    await expect(address).toHaveValue(first);

    await cancel.click();
    await confirm.getByRole("button", { name: "Cancel the link" }).click();
    await expect(page.getByText("Link cancelled", { exact: true })).toBeVisible();
    await expect(address).toHaveCount(0);
    const mine = (await payments(page, `&invoiceId=${inv.id}`)).items;
    expect(mine.filter((p) => p.status === "PENDING")).toEqual([]);
    expect(mine.filter((p) => p.failureCode === "cancelled")).toHaveLength(1);
    await get.click();
    await expect(address).not.toHaveValue(first);
  });

  test("a double click makes one link only", async ({ page }) => {
    const inv = await openSent(page);
    await getPaid(page).getByRole("button", { name: "Get pay link" }).dblclick();
    await expect(getPaid(page).getByLabel("Pay link address")).toBeVisible();
    expect((await payments(page, `&invoiceId=${inv.id}`)).items.filter((p) => p.status === "PENDING")).toHaveLength(1);
  });

  test("when copying is blocked the address is selected and the screen says to copy it by hand", async ({ page }) => {
    await openSent(page);
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("blocked")) }, configurable: true }));
    await getPaid(page).getByRole("button", { name: "Get pay link" }).click();
    const address = getPaid(page).getByLabel("Pay link address");
    await getPaid(page).getByRole("button", { name: "Copy" }).click();
    await expect(page.getByText("Copying is blocked here. The link is selected, copy it by hand.")).toBeVisible();
    await expect(address).toBeFocused();
    expect(await address.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe(await address.inputValue());
  });

  test("a waiting link can be paid or cancelled from the Payments screen", async ({ page }) => {
    const inv = await openSent(page);
    await getPaid(page).getByRole("button", { name: "Get pay link" }).click();
    await expect(getPaid(page).getByLabel("Pay link address")).toBeVisible();
    await moneyNav(page).getByRole("link", { name: "Payments" }).click();
    const waiting = paymentRows(page).filter({ hasText: inv.number }).filter({ hasText: "Waiting for the customer" });
    await expect(waiting).toContainText(peso(inv.totalMinor));
    await waiting.getByRole("button", { name: `Cancel the pay link for ${inv.number}` }).click();
    await page.getByRole("dialog", { name: "Cancel this pay link?" }).getByRole("button", { name: "Cancel the link" }).click();
    await expect(paymentRows(page).filter({ hasText: inv.number }).filter({ hasText: "Link cancelled before it was paid" })).toHaveCount(1);
    await expect(waiting).toHaveCount(0);
  });
});

test.describe("button names", () => {
  test("P4B-S6: the Cancel link button on a payment row is named with the words it shows", async ({ page }) => {
    test.fail(true, "P4B-S6: it reads 'Cancel link' but is named 'Cancel the pay link for INV-...' (WCAG 2.5.3, axe label-content-name-mismatch)");
    const inv = await openSent(page);
    await getPaid(page).getByRole("button", { name: "Get pay link" }).click();
    await expect(getPaid(page).getByLabel("Pay link address")).toBeVisible();
    await moneyNav(page).getByRole("link", { name: "Payments" }).click();
    await expect(paymentRows(page).filter({ hasText: inv.number }).first()).toBeVisible();
    await axe(page);
  });
});

test.describe("record payment", () => {
  test("too much, nothing, three decimals and a future date are refused in words; one centavo, then the rest, makes it Paid", async ({ page }) => {
    const inv = await openSent(page);
    await getPaid(page).getByRole("button", { name: "Record payment" }).click();
    const dialog = page.getByRole("dialog", { name: "Record a payment" });
    const amount = dialog.getByLabel("Amount (₱)");
    const submit = dialog.getByRole("button", { name: "Record payment" });
    await expect(dialog).toContainText(`${peso(inv.totalMinor)} is still to pay.`);

    for (const [typed, words] of [
      [((inv.totalMinor + 1) / 100).toFixed(2), `That is more than the ${peso(inv.totalMinor)} still to pay.`],
      ["999999999999999999", `That is more than the ${peso(inv.totalMinor)} still to pay.`],
      ["0", "Enter an amount above zero"],
      ["-5", "Enter an amount above zero"],
      ["1.234", "Enter an amount above zero"],
      ["1e3", "Enter an amount above zero"],
    ] as const) {
      await amount.fill(typed);
      await submit.click();
      await expect(dialog.getByRole("alert"), typed).toContainText(words);
    }
    await amount.fill("0.01");
    await dialog.getByLabel("When did it arrive?").fill("2027-01-01T10:00");
    await submit.click();
    await expect(dialog.getByRole("alert")).toContainText("This cannot be in the future.");
    await dialog.getByLabel("When did it arrive?").fill("2026-12-07T09:00");

    await submit.dblclick();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(`₱0.01 recorded on ${inv.number}`)).toBeVisible();
    let mine = (await payments(page, `&invoiceId=${inv.id}`)).items.filter((p) => p.status === "SUCCEEDED");
    expect(mine.map((p) => p.amountMinor)).toEqual([1]);
    expect(await invoice(page, inv.id)).toMatchObject({ status: "PART_PAID", amountDueMinor: inv.totalMinor - 1 });

    await getPaid(page).getByRole("button", { name: "Record payment" }).click();
    await expect(amount).toHaveValue(((inv.totalMinor - 1) / 100).toFixed(2));
    await amount.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(getPaid(page)).toHaveCount(0);
    mine = (await payments(page, `&invoiceId=${inv.id}`)).items.filter((p) => p.status === "SUCCEEDED");
    expect(mine.reduce((s, p) => s + p.amountMinor, 0)).toBe(inv.totalMinor);
    expect(await invoice(page, inv.id)).toMatchObject({ status: "PAID", amountDueMinor: 0 });
  });

  test("the dialog opens and closes by keyboard, keeps focus inside, and gives it back", async ({ page }) => {
    await openSent(page);
    const open = getPaid(page).getByRole("button", { name: "Record payment" });
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Record a payment" });
    await expect(dialog.getByLabel("Amount (₱)")).toBeFocused();
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    await axe(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("P4B-S3: an invoice paid elsewhere while the dialog is open: the person can still read why nothing was recorded", async ({ page }) => {
    test.fail(true, "P4B-S3: the message is drawn inside the Get paid block, which is removed as soon as the invoice reloads as Paid");
    const inv = await openSent(page);
    await getPaid(page).getByRole("button", { name: "Record payment" }).click();
    const dialog = page.getByRole("dialog", { name: "Record a payment" });
    await expect(dialog).toBeVisible();
    const other = await page.evaluate(
      async ([id, amountMinor]) =>
        (await fetch(`/api/v1/invoices/${id}/payments`, { method: "POST", headers: { "x-demo-persona": "usr-morgan", "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ amountMinor, method: "CASH", receivedAt: "2026-12-07T01:00:00.000Z" }) })).status,
      [inv.id, inv.totalMinor] as const,
    );
    expect(other).toBe(201);
    await dialog.getByRole("button", { name: "Record payment" }).click();
    await expect(dialog).toBeHidden();
    await expect(main(page).getByRole("heading", { level: 2, name: inv.number })).toBeVisible();
    await expect(getPaid(page)).toHaveCount(0);
    expect((await payments(page, `&invoiceId=${inv.id}`)).items.filter((p) => p.status === "SUCCEEDED"), "paid once").toHaveLength(1);
    await expect(page.getByText("Nothing can be paid on this invoice any more.")).toBeVisible({ timeout: 3000 });
  });
});

test.describe("payments list", () => {
  test("every tab and way of paying shows the data's own count and amounts, and Clear filters resets", async ({ page }) => {
    await page.goto("/invoices/payments");
    await expect(paymentRows(page)).toHaveCount(10);
    const all = (await payments(page)).items;
    const total = (await payments(page)).total;
    await expect(main(page).getByText(`of ${total} payments`)).toBeVisible();
    for (const [i, p] of all.slice(0, 10).entries()) {
      await expect(paymentRows(page).nth(i)).toContainText(p.invoiceNumber);
      await expect(paymentRows(page).nth(i)).toContainText(peso(p.amountMinor));
    }
    const tabs = main(page).getByRole("group", { name: "Show payments" });
    for (const [label, status] of [["Received", "SUCCEEDED"], ["Waiting", "PENDING"], ["Failed", "FAILED"], ["Refunded", "REFUNDED"]] as const) {
      await tabs.getByRole("button", { name: label }).click();
      const n = (await payments(page, `&status=${status}`)).total;
      if (n === 0) await expect(main(page).getByText("No payments match")).toBeVisible();
      else await expect(main(page).getByText(`of ${n} ${n === 1 ? "payment" : "payments"}`)).toBeVisible();
    }
    await tabs.getByRole("button", { name: "All" }).click();
    await page.getByRole("combobox", { name: "How it was paid" }).click();
    await page.getByRole("option", { name: "Cash" }).click();
    await expect(main(page).getByText(`of ${(await payments(page, "&method=CASH")).total} payments`)).toBeVisible();
    // A deposit's row says "Deposit" instead of how it was paid.
    await expect(paymentRows(page).filter({ hasNotText: /Cash|Deposit/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(main(page).getByText(`of ${total} payments`)).toBeVisible();
  });

  test("P4B-S4: a page number past the end shows the last page, not an empty list counting 981 to 72", async ({ page }) => {
    test.fail(true, "P4B-S4: page is not clamped on Payments or Check the books (open items do clamp)");
    await page.goto("/invoices/payments?page=99");
    await expect(main(page).getByText(/of \d+ payments/)).toBeVisible();
    await expect(paymentRows(page).first()).toBeVisible({ timeout: 3000 });
  });
});

test.describe("refunds", () => {
  test("cash in part then in full: done at once, the maximum follows, and the invoice owes it again", async ({ page }) => {
    const p = await openPayment(page, plainCash);
    const before = await invoice(page, p.invoiceId);
    const dialog = page.getByRole("dialog");
    const refund = () => row(page, p).getByRole("button", { name: /^Refund/ });

    await refund().click();
    await expect(dialog).toContainText(`Up to ${peso(p.amountMinor)}.`);
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(dialog.getByRole("alert").first()).toBeVisible();
    // The form moves focus to the box in error a moment later: wait for it, or typing elsewhere lands in that box.
    await expect(dialog.getByLabel("Why is it being refunded?")).toBeFocused();
    await dialog.getByLabel("Amount to refund (₱)").fill(((p.amountMinor + 1) / 100).toFixed(2));
    await dialog.getByLabel("Why is it being refunded?").fill("Qa part refund");
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(dialog.getByText(`You can refund at most ${peso(p.amountMinor)}.`)).toBeVisible();
    await dialog.getByLabel("Amount to refund (₱)").fill("0.01");
    await dialog.getByRole("button", { name: "Refund", exact: true }).dblclick();
    await expect(dialog.getByRole("heading", { name: "Refund recorded" })).toBeVisible();
    await expect(dialog).toContainText("₱0.01 is recorded as given back");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(row(page, p)).toContainText("Received, part refunded");
    await expect(row(page, p)).toContainText("₱0.01 refunded");
    expect((await payments(page, `&invoiceId=${p.invoiceId}`)).items.find((x) => x.id === p.id)).toMatchObject({ refundedMinor: 1, status: "SUCCEEDED" });

    await refund().click();
    await expect(dialog.getByLabel("Amount to refund (₱)")).toHaveValue(((p.amountMinor - 1) / 100).toFixed(2));
    await dialog.getByLabel("Why is it being refunded?").fill("Qa the rest");
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(row(page, p)).toContainText("Refunded");
    await expect(refund()).toHaveCount(0);
    expect(await invoice(page, p.invoiceId)).toMatchObject({ paidMinor: before.paidMinor - p.amountMinor, amountDueMinor: before.amountDueMinor + p.amountMinor });
  });

  test("a card refund waits for the bank, is still waiting after a reload, lowers the maximum, and settles later", async ({ page }) => {
    const p = await openPayment(page, (x) => plainCard(x) && x.amountMinor > 200);
    const dialog = page.getByRole("dialog");
    await row(page, p).getByRole("button", { name: /^Refund/ }).click();
    await dialog.getByLabel("Amount to refund (₱)").fill("1.00");
    await dialog.getByLabel("Why is it being refunded?").fill("Qa card refund");
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Waiting for the bank" })).toBeVisible();
    await expect(dialog).toContainText("the bank has not confirmed it yet");
    await axe(page);
    await dialog.getByRole("button", { name: "Done" }).click();

    await page.reload();
    await loaded(row(page, p)).toContainText("Refund of ₱1.00 is waiting for the bank");
    await expect(row(page, p)).not.toContainText("₱1.00 refunded");
    await row(page, p).getByRole("button", { name: /^Refund/ }).click();
    await expect(dialog).toContainText(`Up to ${peso(p.amountMinor - 100)}. ₱1.00 more is already waiting for the bank.`);
    await dialog.getByRole("button", { name: "Keep the payment" }).click();

    // The demo bank confirms after 30 seconds of its clock.
    await page.clock.setFixedTime(new Date(Date.parse(FIXED_NOW) + 31_000));
    await page.reload();
    await loaded(row(page, p)).toContainText("₱1.00 refunded");
    await expect(row(page, p)).not.toContainText("waiting for the bank");
  });

  test("a disputed payment says the customer disputed it, never 'refund', and has no Refund button", async ({ page }) => {
    const p = await openPayment(page, (x) => x.pendingDisputeMinor > 0);
    const disputed = paymentRows(page).filter({ hasText: "disputed" });
    await expect(disputed).toContainText(`The customer disputed ${peso(p.pendingDisputeMinor)} with their bank`);
    await expect(disputed).not.toContainText(/refund/i);
    await expect(disputed.getByRole("button")).toHaveCount(0);
    await axe(page);
    await page.goto("/invoices/books");
    const line = main(page).getByRole("list", { name: "Checked invoices" }).getByRole("listitem").filter({ hasText: p.invoiceNumber });
    await expect(line).toContainText("Customer disputed this payment with their bank");
  });

  test("the refund dialog works by keyboard and Escape returns focus to its button", async ({ page }) => {
    const p = await openPayment(page, plainCash);
    const open = row(page, p).getByRole("button", { name: /^Refund/ });
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Refund a payment" });
    await expect(dialog.getByLabel("Amount to refund (₱)")).toBeFocused();
    await axe(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("leaving with the dialog open closes it and the page still works", async ({ page }) => {
    await page.goto("/invoices");
    await moneyNav(page).getByRole("link", { name: "Payments" }).click();
    await paymentRows(page).getByRole("button", { name: /^Refund/ }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await moneyNav(page).getByRole("link", { name: "Payments" }).click();
    await expect(paymentRows(page).first()).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("P4B-S2: closing the dialog while a refund is being sent does not leave the person thinking it was called off", async ({ page }) => {
    test.fail(true, "P4B-S2: 'Keep the payment' stays enabled while sending; the refund still happens and nothing says so");
    const p = await openPayment(page, plainCash);
    await page.evaluate(() => localStorage.setItem("dispatchly.mock-scenario", "slow"));
    await page.reload();
    await row(page, p).getByRole("button", { name: /^Refund/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Why is it being refunded?").fill("Qa slow refund");
    await dialog.getByRole("button", { name: "Refund", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Sending…" })).toBeVisible();
    const keep = dialog.getByRole("button", { name: "Keep the payment" });
    if (await keep.isDisabled()) return;
    await keep.click();
    await expect(row(page, p)).toContainText("Refunded", { timeout: 15_000 });
    // The money went back after "Keep the payment": something has to say so.
    await expect(page.getByText(/recorded as given back|refund recorded|was refunded/i)).toBeVisible({ timeout: 3000 });
  });

  test("P4B-S5: after a full refund removes the button, focus stays somewhere useful", async ({ page }) => {
    test.fail(true, "P4B-S5: focus drops to <body> when the button that opened the dialog is gone");
    const p = await openPayment(page, plainCash);
    await row(page, p).getByRole("button", { name: /^Refund/ }).press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Why is it being refunded?").fill("Qa full refund");
    await dialog.getByRole("button", { name: "Refund", exact: true }).press("Enter");
    await dialog.getByRole("button", { name: "Done" }).press("Enter");
    await expect(dialog).toBeHidden();
    await expect(row(page, p).getByRole("button", { name: /^Refund/ })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName), { timeout: 3000 }).not.toBe("BODY");
  });
});

test.describe("check the books", () => {
  test("totals, the three piles and each row equal the data; a pile and a problem filter the list", async ({ page }) => {
    await page.goto("/invoices/books");
    await expect(glance(page)).toBeVisible();
    const data = await books(page);
    const s = data.summary;
    for (const [label, minor] of [["Billed", s.invoicedMinor], ["Received", s.receivedMinor], ["Refunded", s.refundedMinor], ["Still to come in", s.outstandingMinor], ["Owed back to customers", s.creditMinor]] as const) {
      await expect(glance(page).locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("+ dd")).toHaveAttribute("title", peso(minor));
    }
    await expect(glance(page)).toContainText(`Out of ${s.invoiceCount} invoices sent in these dates.`);
    expect(s.matched + s.open + s.mismatched).toBe(s.invoiceCount);
    // Only the invoices themselves: a flagged one has a list of what to check inside it.
    const lines = main(page).getByRole("list", { name: "Checked invoices" }).locator(":scope > li");
    for (const [i, r] of data.items.slice(0, 5).entries()) {
      await expect(lines.nth(i)).toContainText(r.invoiceNumber);
      await expect(lines.nth(i)).toContainText(`Billed${peso(r.totalMinor)}`);
      await expect(lines.nth(i)).toContainText(`Received${peso(r.computedPaidMinor)}`);
    }
    await glance(page).getByRole("button", { name: new RegExp(`^Needs checking ?${s.mismatched}$`) }).click();
    await expect(lines).toHaveCount(s.mismatched);
    await page.getByRole("combobox", { name: "Problem found" }).click();
    await page.getByRole("option", { name: /^Customer disputed this payment/ }).click();
    await expect(lines).toHaveCount(1);
    await expect(glance(page)).toContainText(`Out of ${s.invoiceCount} invoices`);
    await axe(page);
  });

  test("dates: the wrong order, more than 366 days and an empty box are said in words; open items stay", async ({ page }) => {
    await page.goto("/invoices/books");
    const from = page.getByLabel("Sent from");
    const to = page.getByLabel("To", { exact: true });
    const problem = main(page).getByRole("alert");
    const items = (await anomalies(page)).total;

    await from.fill("2026-12-07");
    await expect(from).toHaveValue("2026-12-07");
    await expect(page).toHaveURL(/from=2026-12-07/);
    await to.fill("2026-01-01");
    await expect(problem).toHaveText("The start date must be on or before the end date.");
    await expect(openItems(page)).toHaveCount(items);
    await axe(page);
    await from.fill("2024-01-01");
    await expect(problem).toHaveText("Choose at most 366 days.");
    await from.fill("");
    await expect(problem).toHaveText("Choose both dates.");

    await page.getByRole("group", { name: "Quick dates" }).getByRole("button", { name: "30 days" }).click();
    await expect(from).toHaveValue("2026-11-08");
    await expect(to).toHaveValue("2026-12-07");
    await expect(problem).toHaveCount(0);
    await from.fill("2027-01-01");
    // Each box writes both dates from what the screen last drew: let it catch up before typing in the other one.
    await expect(problem).toHaveText("The start date must be on or before the end date.");
    await to.fill("2027-01-31");
    await expect(glance(page)).toContainText("Nothing to check");
    await expect(main(page).getByText("No invoices in these dates")).toBeVisible();
  });

  test("the owner marks an open item handled with a note; a short note is refused; focus lands on the heading", async ({ page }) => {
    await page.goto("/invoices/books");
    await expect(openItems(page).first()).toBeVisible();
    const before = await anomalies(page);
    const handle = openItems(page).first().getByRole("button", { name: /^Mark handled/ });
    await handle.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Mark as handled" });
    const note = dialog.getByLabel("What did you check or do?");
    await expect(note).toBeFocused();
    await axe(page);
    await page.keyboard.press("Escape");
    await expect(handle).toBeFocused();

    await handle.press("Enter");
    await note.fill("ok");
    await dialog.getByRole("button", { name: "Mark handled" }).click();
    await expect(note).toHaveAttribute("aria-invalid", "true");
    await note.fill("   a   ");
    await dialog.getByRole("button", { name: "Mark handled" }).click();
    await expect(note).toHaveAttribute("aria-invalid", "true");
    await note.fill("Checked with the bank, qa");
    await dialog.getByRole("button", { name: "Mark handled" }).click();
    await expect(dialog).toBeHidden();
    await expect(openItems(page)).toHaveCount(before.total - 1);
    await expect(main(page).getByRole("heading", { level: 2, name: /^Open items to check/ })).toBeFocused();
    await page.reload();
    await loaded(openItems(page)).toHaveCount(before.total - 1);
  });

  test("handled in another tab first: the note is not saved twice and the screen says so", async ({ page }) => {
    await page.goto("/invoices/books");
    await openItems(page).first().getByRole("button", { name: /^Mark handled/ }).click();
    const dialog = page.getByRole("dialog", { name: "Mark as handled" });
    const [target] = (await anomalies(page)).items;
    expect((await call(page, "POST", `/api/v1/reconciliation/anomalies/${target!.id}/resolve`, "admin", { note: "other tab" })).status).toBe(200);
    await dialog.getByLabel("What did you check or do?").fill("Too late, qa");
    await dialog.getByRole("button", { name: "Mark handled" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Someone already marked this handled");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
  });
});

test.describe("invoice numbers on the money screens", () => {
  for (const [name, path, link] of [
    ["Payments", "/invoices/payments", (page: Page) => paymentRows(page).first().getByRole("link")],
    ["Check the books", "/invoices/books", (page: Page) => main(page).getByRole("list", { name: "Checked invoices" }).getByRole("link").first()],
    ["Open items", "/invoices/books", (page: Page) => openItems(page).first().getByRole("link")],
  ] as const) {
    test(`at 1440 px the number on ${name} opens that invoice`, async ({ page }) => {
      await page.goto(path);
      const number = (await link(page).innerText()).trim();
      await link(page).click();
      await expect(main(page).getByRole("heading", { level: 2, name: number })).toBeVisible();
    });

    test(`P4B-S1: at 360 px the number on ${name} opens that invoice`, async ({ page }) => {
      test.fail(true, "P4B-S1: below 1280 px /invoices?open=<id> shows only the list; the sheet opens on a row tap only");
      await page.setViewportSize({ width: 360, height: 780 });
      await page.goto(path);
      const number = (await link(page).innerText()).trim();
      await link(page).click();
      await expect(page).toHaveURL(/\/invoices\?open=/);
      await expect(page.getByRole("dialog", { name: number })).toBeVisible({ timeout: 3000 });
    });
  }
});

test.describe("who may do what", () => {
  test.describe("city manager", () => {
    test.use({ persona: "aurelia" });

    test("gets a pay link but cannot record or refund, and the mock refuses both", async ({ page }) => {
      const inv = await openSent(page, "aurelia");
      await expect(getPaid(page).getByRole("button", { name: "Record payment" })).toHaveCount(0);
      await getPaid(page).getByRole("button", { name: "Get pay link" }).click();
      await expect(getPaid(page).getByLabel("Pay link address")).toBeVisible();
      await moneyNav(page).getByRole("link", { name: "Payments" }).click();
      await expect(paymentRows(page).first()).toBeVisible();
      await expect(paymentList(page).getByRole("button", { name: /^Refund/ })).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "City" })).toHaveCount(0);
      const [paid] = (await payments(page, "&status=SUCCEEDED", "aurelia")).items;
      expect((await call(page, "POST", `/api/v1/payments/${paid!.id}/refunds`, "aurelia", { amountMinor: 1, reason: "qa no" })).status).toBe(403);
      expect((await call(page, "POST", `/api/v1/invoices/${inv.id}/payments`, "aurelia", { amountMinor: 1, method: "CASH", receivedAt: "2026-12-07T01:00:00.000Z" })).status).toBe(403);
    });

    test("sees only their own city's payments, books and open items, and cannot mark one handled", async ({ page }) => {
      test.slow();
      await page.goto("/invoices/payments");
      await expect(paymentRows(page).first()).toBeVisible();
      const own = await payments(page, "", "aurelia");
      const everything = await payments(page);
      const cityId = own.items[0]!.cityId;
      expect(own.items.every((p) => p.cityId === cityId)).toBe(true);
      expect(own.total).toBeLessThan(everything.total);
      await expect(main(page).getByText(`of ${own.total} payments`)).toBeVisible();

      // Another city's records, asked for directly or through the address bar.
      const foreign = everything.items.find((p) => p.cityId !== cityId)!;
      expect((await payments(page, `&invoiceId=${foreign.invoiceId}`, "aurelia")).total).toBe(0);
      for (const path of [`/api/v1/payments/${foreign.id}/cancel-link`, `/api/v1/invoices/${foreign.invoiceId}/payment-link`]) expect((await call(page, "POST", path, "aurelia", {})).status, path).toBe(404);
      await page.goto(`/invoices/payments?invoice=${foreign.invoiceId}`);
      await expect(main(page).getByText("No payments match")).toBeVisible();
      await expect(main(page)).not.toContainText(foreign.customerName);

      await page.goto(`/invoices/books?city=${foreign.cityId}`);
      await expect(glance(page)).toBeVisible();
      const mine = await books(page, "", "aurelia");
      expect(mine.items.every((r) => r.cityId === cityId)).toBe(true);
      await expect(glance(page)).toContainText(`Out of ${mine.total} invoices`);
      await expect(page.getByRole("combobox", { name: "City" })).toHaveCount(0);
      await expect(page.getByText("Only the owner can mark them handled.")).toBeVisible();
      await expect(page.getByRole("button", { name: /^Mark handled/ })).toHaveCount(0);
      const items = await anomalies(page, "aurelia");
      expect(items.items.every((a) => a.cityId === cityId)).toBe(true);
      await expect(openItems(page)).toHaveCount(items.total);
      const foreignItem = (await anomalies(page)).items.find((a) => a.cityId !== cityId)!;
      expect((await call(page, "POST", `/api/v1/reconciliation/anomalies/${foreignItem.id}/resolve`, "aurelia", { note: "not mine" })).status).toBe(403);
      await axe(page);
    });
  });

  for (const persona of ["staff", "sub"] as const) {
    test.describe(persona === "staff" ? "cleaner" : "partner team", () => {
      test.use({ persona });
      test("the money screens and their data are refused", async ({ page }) => {
        for (const path of ["/invoices/payments", "/invoices/books"]) {
          await page.goto(path);
          const denied = page.getByRole("alert").filter({ has: page.getByRole("link", { name: "Go to your home screen" }) });
          await expect(denied).toContainText("Invoices page");
          await expect(main(page)).not.toContainText("₱");
        }
        const id = PERSONAS[persona].id;
        for (const path of ["/api/v1/payments", `/api/v1/reconciliation?${RANGE}`, "/api/v1/reconciliation/anomalies"]) {
          expect(await page.evaluate(async ([p, who]) => (await fetch(p!, { headers: { "x-demo-persona": who! } })).status, [path, id] as const), path).toBe(403);
        }
      });
    });
  }
});

test.describe("phone width (360 px)", () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true });

  test("pay link, record, refund, books and resolve fit the screen and pass axe", async ({ page }) => {
    test.slow();
    await page.goto("/invoices");
    const inv = (await allInvoices(page)).items.find(nothingPaid)!;
    await page.getByRole("searchbox", { name: "Search by number, name or job" }).fill(inv.number);
    await main(page).getByRole("button", { name: new RegExp(`^${inv.number}`) }).click();
    const sheet = page.getByRole("dialog", { name: inv.number });

    await sheet.getByRole("button", { name: "Record payment" }).click();
    const record = page.getByRole("dialog", { name: "Record a payment" });
    await expect(record).toBeVisible();
    await sideways(page);
    await axe(page);
    await record.getByRole("button", { name: "Cancel" }).click();

    await sheet.getByRole("button", { name: "Get pay link" }).click();
    await expect(sheet.getByLabel("Pay link address")).toBeVisible();
    await expect(sheet.getByText(peso(inv.totalMinor), { exact: true }).first()).toBeVisible();
    await sideways(page);
    await axe(page);
    // Cancelled before the list is scanned: its Cancel button has its own defect (P4B-S6, above).
    await sheet.getByRole("button", { name: "Cancel link" }).click();
    await page.getByRole("dialog", { name: "Cancel this pay link?" }).getByRole("button", { name: "Cancel the link" }).click();
    await expect(page.getByText("Link cancelled", { exact: true })).toBeVisible();

    await page.goto("/invoices/payments");
    await expect(paymentRows(page).first()).toBeVisible();
    await sideways(page);
    await axe(page);
    await paymentRows(page).getByRole("button", { name: /^Refund/ }).first().click();
    await expect(page.getByRole("dialog", { name: "Refund a payment" })).toBeVisible();
    await sideways(page);
    await axe(page);
    await page.keyboard.press("Escape");

    await page.goto("/invoices/books");
    await expect(openItems(page).first()).toBeVisible();
    await sideways(page);
    await axe(page);
    await openItems(page).first().getByRole("button", { name: /^Mark handled/ }).click();
    await expect(page.getByRole("dialog", { name: "Mark as handled" })).toBeVisible();
    await sideways(page);
    await axe(page);
  });
});
