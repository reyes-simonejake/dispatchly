/**
 * Phase 3 against the in-browser mock API: public quote, board done gate, crew phone view, photo limits, booking area check,
 * and who must NOT see pricing. Needs the Phase 3 web UI (PR #62): the whole file is skipped on a checkout that has no crew job page.
 * Selectors follow handoffs/2026-12-15-frontend-to-qa-phase3.md (test ids) and roles (names) everywhere else.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Locator, type Page } from "@playwright/test";
import { expect, test } from "../fixtures/test";

const PHASE3_UI = existsSync(fileURLToPath(new URL("../../apps/web/src/components/crew/crew-job-page.tsx", import.meta.url)));
test.skip(!PHASE3_UI, "needs the Phase 3 web UI (PR #62: apps/web/src/components/crew/crew-job-page.tsx is not on this checkout)");

const DENIED = /You can’t open the .+ page/;
const MONEY = /₱|PHP|\bVAT\b/;

/** Chooses an option of a select, retrying the whole open-and-click: the list can re-render while it is opening. */
async function choose(page: Page, field: Locator, option: string | RegExp | number) {
  await expect(async () => {
    await field.click();
    const o = typeof option === "number" ? page.getByRole("option").nth(option) : page.getByRole("option", { name: option });
    await o.click({ timeout: 2_000 });
    await expect(field).not.toHaveText(/^Choose/, { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

/** Opens the booking sheet from the button (a deep link to ?new=1 loses what is typed in the first moments after load: observation F1 in the report). */
async function openBookingSheet(page: Page) {
  await page.goto("/jobs");
  await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible();
  await page.getByRole("button", { name: "Book a job" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("combobox", { name: "Accepted quote" })).toBeVisible();
  return sheet;
}

test.describe("public quote page", () => {
  test("an open quote shows the money, a valid-until date and accepts by typing a name", async ({ page }) => {
    await page.goto("/quote/demo-open");
    await expect(page.getByTestId("valid-until")).toBeVisible();
    await expect(page.getByRole("main")).toContainText(/₱/);
    const accept = page.getByRole("button", { name: "Accept this quote" });
    await accept.click();
    await expect(page.getByText(/name/i).first()).toBeVisible(); // a name is required: still not accepted
    await expect(page.getByTestId("state-accepted")).toHaveCount(0);
    await page.getByLabel("Your full name").fill("Teresa Villanueva");
    await accept.click();
    await expect(page.getByTestId("state-accepted")).toBeVisible();
    await expect(page.getByRole("button", { name: "Accept this quote" })).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("state-accepted")).toBeVisible(); // final, saved
  });

  test("declining takes an optional reason and is final", async ({ page }) => {
    await page.goto("/quote/demo-open");
    await page.getByRole("button", { name: "Decline" }).click();
    await page.getByLabel(/Reason/).fill("Found a cheaper offer");
    await page.getByRole("button", { name: "Yes, decline" }).click();
    await expect(page.getByTestId("state-declined")).toBeVisible();
    await expect(page.getByRole("button", { name: "Accept this quote" })).toHaveCount(0);
  });

  test("an expired quote cannot be answered", async ({ page }) => {
    await page.goto("/quote/demo-expired");
    await expect(page.getByTestId("state-expired")).toBeVisible();
    await expect(page.getByRole("button", { name: "Accept this quote" })).toHaveCount(0);
  });

  test("an already accepted and an already declined quote say so", async ({ page }) => {
    await page.goto("/quote/demo-accepted");
    await expect(page.getByTestId("state-accepted")).toBeVisible();
    await page.goto("/quote/demo-declined");
    await expect(page.getByTestId("state-declined")).toBeVisible();
  });

  test("an unknown link looks like any other missing page and leaks nothing", async ({ page }) => {
    await page.goto("/quote/not-a-real-token");
    await expect(page.getByTestId("state-accepted")).toHaveCount(0);
    await expect(page.getByRole("main")).not.toContainText(/@|\b09\d{2}\b/);
  });

  test("the page shows no phone, email or internal id", async ({ page }) => {
    await page.goto("/quote/demo-open");
    await expect(page.getByTestId("valid-until")).toBeVisible();
    const text = await page.getByRole("main").innerText();
    expect(text).not.toMatch(/@\w+\.\w+/);
    expect(text).not.toMatch(/\b(?:\+?63|0)9\d{2}[\s-]?\d{3}[\s-]?\d{4}\b/);
    expect(text).not.toMatch(/\b(lead|usr|cus|qte)-[a-z0-9-]+\b/i);
  });
});

test.describe("jobs board: DONE (Finished) is blocked until the required checklist is ticked", () => {
  test("dropping a job that is being cleaned into Finished shows what is left and the job stays", async ({ page }) => {
    await page.goto("/jobs?view=board");
    const card = page.getByRole("main").getByRole("button", { name: /Cleaning now\.$/ }).first();
    await expect(card).toBeVisible();
    await card.focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("status").filter({ hasText: / is over Cleaning now\.$/ })).toBeAttached();
    await expect(async () => {
      await page.keyboard.press("ArrowRight");
      await expect(page.getByText(/ is over Finished\.$/)).toBeAttached({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("Space");
    const dialog = page.getByTestId("done-blocked");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/required step/);
    await expect(dialog.getByRole("listitem").first()).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("heading", { level: 2, name: /^Cleaning now/ })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("main").getByRole("button", { name: /Cleaning now\.$/ }).first()).toBeVisible();
  });
});

test.describe("crew phone view (360 px)", () => {
  test.use({ persona: "staff", viewport: { width: 360, height: 740 }, hasTouch: true });

  async function openRunningJob(page: Page) {
    await page.goto("/today");
    await page.getByRole("link", { name: /Continue: checklist and photos/ }).click();
    await expect(page.getByTestId("crew-action-bar")).toBeVisible();
  }

  test("the page never scrolls sideways and the action bar stays on screen", async ({ page }) => {
    await openRunningJob(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole("button", { name: "I’m finished" })).toBeInViewport();
  });

  test("the crew view carries no price, customer or other crew", async ({ page }) => {
    await openRunningJob(page);
    const text = await page.getByRole("main").innerText();
    expect(text).not.toMatch(MONEY);
    expect(text).not.toMatch(/invoice|payout|commission/i);
  });

  test("start, tick, finish: the finish button opens only when the required steps are done", async ({ page }) => {
    await page.goto("/today");
    await page.getByRole("button", { name: "Start cleaning" }).first().click();
    await expect(page).toHaveURL(/\/today\/[^/]+$/);
    const finish = page.getByRole("button", { name: "I’m finished" });
    await expect(finish).toBeDisabled();
    const needed = page.getByRole("listitem").filter({ hasText: "Needed before you can finish" });
    await expect(needed.first()).toBeVisible();
    while ((await needed.count()) > 0) {
      const before = await needed.count();
      await needed.first().locator("label").click();
      // Fewer than before, not exactly one fewer: the list re-renders as the tick is saved and a count read mid-render flaked (2 of 4, then 4).
      await expect.poll(() => needed.count()).toBeLessThan(before);
    }
    await expect(finish).toBeEnabled();
    // The button opens as soon as the last tick shows, before that tick is saved; a very quick tap can be answered "tick the steps left".
    // Tap again until the job is finished (observation F3 in the report).
    await expect(async () => {
      if (await finish.isEnabled()) await finish.click();
      await expect(page.getByTestId("crew-action-bar")).toHaveCount(0, { timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByText(/^Finished /)).toBeVisible();
  });

  test.describe("photo limits", () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

    async function pick(page: Page, name: string, buffer: Buffer, mimeType: string) {
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Add before photo" }).click();
      await (await chooser).setFiles({ name, mimeType, buffer });
    }

    test("a file that is not a photo is refused with a plain reason", async ({ page }) => {
      await openRunningJob(page);
      await pick(page, "notes.pdf", Buffer.from("%PDF-1.4"), "application/pdf");
      await expect(page.getByText(/isn’t a photo type we accept/)).toBeVisible();
      await expect(page.getByText("0 added")).toBeVisible();
    });

    test("a photo over 10 MB is refused before it is sent", async ({ page }) => {
      await openRunningJob(page);
      await pick(page, "huge.png", Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]), "image/png");
      await expect(page.getByText(/Photos can be up to 10 MB/)).toBeVisible();
      await expect(page.getByText("0 added")).toBeVisible();
    });

    test("a normal photo is accepted", async ({ page }) => {
      await openRunningJob(page);
      await pick(page, "kitchen.png", png, "image/png");
      await expect(page.getByText("1 added")).toBeVisible();
    });
  });
});

test.describe("who must not see pricing", () => {
  test.describe("cleaner (STAFF)", () => {
    test.use({ persona: "staff" });
    for (const path of ["/today", "/jobs"]) {
      test(`${path} has no price or invoice wording`, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.getByRole("main")).toBeVisible();
        const text = await page.getByRole("main").innerText();
        expect(text).not.toMatch(MONEY);
        expect(text).not.toMatch(/invoice|payroll|commission/i);
      });
    }
    test("the money routes are denied", async ({ page }) => {
      for (const path of ["/invoices", "/staff", "/dashboard", "/calendar"]) {
        await page.goto(path);
        await expect(page.getByRole("alert").filter({ hasText: DENIED }), path).toBeVisible();
      }
    });
  });

  test.describe("partner team (SUBCONTRACTOR)", () => {
    test.use({ persona: "sub" });
    test("sees no pricing, no other crew and cannot open the schedule or invoices of others", async ({ page }) => {
      await page.goto("/today");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const text = await page.getByRole("main").innerText();
      expect(text).not.toMatch(MONEY);
      for (const path of ["/dashboard", "/leads", "/calendar", "/staff", "/customers"]) {
        await page.goto(path);
        await expect(page.getByRole("alert").filter({ hasText: DENIED }), path).toBeVisible();
      }
    });
  });
});

test.describe("calendar: a double booking is refused, then overridden with a reason", () => {
  /** Picks up Dalisay Design Studio's 3:15 PM clean (Bea's row) and nudges it 30 minutes earlier, into the job before it plus the travel buffer. */
  async function moveIntoClash(page: Page) {
    await page.goto("/calendar");
    const block = page.getByRole("link", { name: /^Dalisay Design Studio Inc\., Regular clean, 3:15 PM/ });
    await expect(block).toBeVisible();
    await block.focus();
    await page.keyboard.press("Space");
    await expect(page.getByText(/^Moving Dalisay Design Studio/)).toBeAttached();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByText(/2:45 PM to 4:45 PM, Bea Santillan$/)).toBeAttached();
    await page.keyboard.press("Enter");
  }

  test("the clash names who is busy and why, and 'Choose another time' leaves the job where it was", async ({ page }) => {
    await moveIntoClash(page);
    const dialog = page.getByTestId("conflict-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Bea Santillan");
    await expect(dialog.getByRole("list", { name: "Who is not free" })).toBeVisible();
    await dialog.getByRole("button", { name: "Choose another time" }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    const row = page.getByRole("region", { name: /Jobs by cleaner/ });
    await expect(row.getByRole("link", { name: /^Dalisay Design Studio Inc\., Regular clean, 3:15 PM – 5:15 PM, Booked/ })).toBeVisible();
  });

  test("a manager can book anyway, but only with a reason of at least 5 characters", async ({ page }) => {
    await moveIntoClash(page);
    const dialog = page.getByTestId("conflict-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Book anyway" }).click();
    await expect(dialog.getByText(/at least 5|too short|reason/i).first()).toBeVisible(); // no reason: still open
    await dialog.getByLabel("Why are you booking it anyway?").fill("no");
    await dialog.getByRole("button", { name: "Book anyway" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Why are you booking it anyway?").fill("Customer can only do afternoons, Arnel agreed");
    await dialog.getByRole("button", { name: "Book anyway" }).click();
    await expect(dialog).toBeHidden();
  });
});

test.describe("booking a job", () => {
  test("an address outside the covered area is flagged and can be booked on purpose", async ({ page }) => {
    const sheet = await openBookingSheet(page);
    const outside = sheet.getByTestId("outside-area");
    // The form can be wiped by a re-navigation shortly after load (observation F1 in the report): fill everything again until the submit is accepted.
    await expect(async () => {
      await choose(page, sheet.getByRole("combobox", { name: "Type of cleaning" }), 0);
      await sheet.getByLabel("Street address").fill("1 Far Away Road");
      await sheet.getByLabel("Postcode").fill("9000");
      await choose(page, sheet.getByRole("combobox", { name: "Accepted quote" }), 0);
      await expect(sheet.getByTestId("quote-money")).toContainText(/Total ₱.*Deposit ₱.*balance ₱/);
      await sheet.getByRole("button", { name: "Book job" }).click();
      await expect(outside).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 25_000 });
    await expect(outside).toContainText("outside the area we cover");
    await outside.getByRole("button", { name: "Book it anyway" }).click();
    await expect(sheet).toBeHidden();
  });
});

test.describe("the demo story, mock mode: quote accepted, then booked", () => {
  test("a quote the customer accepts shows up in the booking list and can be booked", async ({ page }) => {
    test.setTimeout(60_000); // two sheets, a public page and a retried form: over 30 s when every worker is busy
    let sheet = await openBookingSheet(page);
    await sheet.getByRole("combobox", { name: "Accepted quote" }).click();
    await expect(page.getByRole("option").first()).toBeVisible();
    const before = await page.getByRole("option").allInnerTexts();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    await page.goto("/quote/demo-open");
    await page.getByLabel("Your full name").fill("Teresa Villanueva");
    await page.getByRole("button", { name: "Accept this quote" }).click();
    await expect(page.getByTestId("state-accepted")).toBeVisible();

    sheet = await openBookingSheet(page);
    await sheet.getByRole("combobox", { name: "Accepted quote" }).click();
    await expect(page.getByRole("option")).toHaveCount(before.length + 1);
    const added = (await page.getByRole("option").allInnerTexts()).find((t) => !before.includes(t));
    expect(added, "the accepted quote is now offered for booking").toBeTruthy();
    await page.getByRole("option", { name: added! }).click();
    await expect(sheet.getByTestId("quote-money")).toBeVisible();
    const outside = sheet.getByTestId("outside-area");
    await expect(async () => {
      await choose(page, sheet.getByRole("combobox", { name: "Accepted quote" }), added!);
      // A quote that has a service fixes the type of cleaning (read-only); a quote without one still asks for it.
      if (await sheet.getByRole("combobox", { name: "Type of cleaning" }).count()) await choose(page, sheet.getByRole("combobox", { name: "Type of cleaning" }), 0);
      // The street and postcode fields stay hidden while one of the customer's saved addresses is selected: ask for a new address on purpose.
      const where = sheet.getByRole("combobox", { name: "Where" });
      if (await where.count()) await choose(page, where, "A new address");
      await sheet.getByLabel("Street address").fill("12 Mabini Street");
      await sheet.getByLabel("Postcode").fill("9000");
      await sheet.getByRole("button", { name: "Book job" }).click();
      await expect(outside).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 40_000 });
    await outside.getByRole("button", { name: "Book it anyway" }).click();
    await expect(page.getByText(/booked for/)).toBeVisible();
  });
});
