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

/**
 * Fills the booking sheet for an address that is outside the covered area, in the one order that cannot race.
 * Choosing a quote starts a request for its customer's saved addresses; when it answers, the sheet switches "Where" to a saved address and
 * HIDES the street and postcode fields (and what was typed in them is lost). That, not a re-navigation, is what wiped the form under load
 * (observation F1): the old tests typed first and retried. So: choose the quote, wait for "Where" (it appears when the addresses arrived),
 * choose "A new address" on purpose, and only then type.
 */
async function fillOutsideAddress(page: Page, sheet: Locator, quote: string | RegExp | number, street: string) {
  await choose(page, sheet.getByRole("combobox", { name: "Accepted quote" }), quote);
  // A quote that has a service fixes the type of cleaning (read-only); a quote without one still asks for it.
  if (await sheet.getByRole("combobox", { name: "Type of cleaning" }).count()) await choose(page, sheet.getByRole("combobox", { name: "Type of cleaning" }), 0);
  const where = sheet.getByRole("combobox", { name: "Where" });
  await expect(where, "the quote's customer has saved addresses in the demo data").toBeVisible();
  await choose(page, where, "A new address");
  await sheet.getByLabel("Street address").fill(street);
  await sheet.getByLabel("Postcode").fill("9000");
  await expect(sheet.getByLabel("Street address")).toHaveValue(street);
  await expect(sheet.getByLabel("Postcode")).toHaveValue("9000");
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
    // Since PR #72 the button opens only once the last tick is saved, so one tap is enough (no retry loop).
    await finish.click();
    await expect(page.getByTestId("crew-action-bar")).toHaveCount(0);
    await expect(page.getByText(/^Finished /)).toBeVisible();
  });

  test.describe("slow server", () => {
    test.use({ scenario: "slow" });
    test("REGRESSION (#72): 'I’m finished' stays shut while the last tick is being saved, then opens", async ({ page }) => {
      await page.goto("/today");
      await page.getByRole("button", { name: "Start cleaning" }).first().click();
      await expect(page).toHaveURL(/\/today\/[^/]+$/);
      const finish = page.getByRole("button", { name: "I’m finished" });
      const needed = page.getByRole("listitem").filter({ hasText: "Needed before you can finish" });
      await expect(needed.first()).toBeVisible();
      // Every save takes 2.5 s in this scenario, so the screen is ahead of the server for a long moment.
      while ((await needed.count()) > 1) {
        const before = await needed.count();
        await needed.first().locator("label").click();
        await expect(needed).toHaveCount(before - 1);
        await expect(page.locator("#finish-saving")).toHaveCount(0, { timeout: 10_000 }); // wait for that save before the next tick
      }
      await needed.first().locator("label").click();
      await expect(needed).toHaveCount(0); // the last tick shows at once
      await expect(page.locator("#finish-saving")).toHaveText("Saving your last tick…");
      await expect(finish).toBeDisabled();
      await expect(finish).toBeEnabled({ timeout: 10_000 }); // and opens only after the save
      await expect(page.locator("#finish-saving")).toHaveCount(0);
    });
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
  test("typed values survive the job list loading behind a deep-linked sheet (PR #72; the deterministic version, with the list held back, is in real/manager-screens.spec.ts)", async ({ page }) => {
    await page.goto("/jobs?new=1");
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("combobox", { name: "Accepted quote" })).toBeVisible();
    await sheet.getByLabel("Street address").fill("14 Typed-Early Street");
    await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible(); // the list has loaded behind the sheet
    await expect(sheet.getByLabel("Street address")).toHaveValue("14 Typed-Early Street");
    await expect(sheet.getByRole("combobox", { name: "Accepted quote" })).toBeVisible();
  });

  test("an address outside the covered area is flagged and can be booked on purpose", async ({ page }) => {
    test.slow(); // a sheet, three selects and a submit: about 20 s on a loaded runner with a cold dev server
    const sheet = await openBookingSheet(page);
    await fillOutsideAddress(page, sheet, 0, "1 Far Away Road");
    await expect(sheet.getByTestId("quote-money")).toContainText(/Total ₱.*Deposit ₱.*balance ₱/);
    await sheet.getByRole("button", { name: "Book job" }).click();
    const outside = sheet.getByTestId("outside-area");
    await expect(outside).toBeVisible();
    await expect(outside).toContainText("outside the area we cover");
    await outside.getByRole("button", { name: "Book it anyway" }).click();
    await expect(sheet).toBeHidden();
  });
});

test.describe("the demo story, mock mode: quote accepted, then booked", () => {
  test("a quote the customer accepts shows up in the booking list and can be booked", async ({ page }) => {
    test.slow(); // two sheets, a public page and a form: over 30 s when every worker is busy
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
    await fillOutsideAddress(page, sheet, added!, "12 Mabini Street");
    await sheet.getByRole("button", { name: "Book job" }).click();
    const outside = sheet.getByTestId("outside-area");
    await expect(outside).toBeVisible();
    await outside.getByRole("button", { name: "Book it anyway" }).click();
    await expect(page.getByText(/booked for/)).toBeVisible();
  });
});

test.describe("reopening a finished job needs a reason (SEC-35, PR #72)", () => {
  /** Picks the first card in "Finished" up with the keyboard and drops it one column to the left, into "Cleaning now". */
  async function dragFinishedLeft(page: Page) {
    await page.goto("/jobs?view=board");
    const card = page.getByRole("main").getByRole("button", { name: /Finished\.$/ }).first();
    await expect(card).toBeVisible();
    const name = (await card.getAttribute("aria-label")) ?? (await card.innerText());
    await card.focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("status").filter({ hasText: / is over Finished\.$/ })).toBeAttached();
    await expect(async () => {
      await page.keyboard.press("ArrowLeft");
      await expect(page.getByText(/ is over Cleaning now\.$/)).toBeAttached({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("Space");
    return name;
  }

  test("dropping a finished job back into Cleaning now asks why, with no one-click 'Yes, reopen it' any more", async ({ page }) => {
    await dragFinishedLeft(page);
    const dialog = page.getByTestId("reopen-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("button", { name: "Yes, reopen it" })).toHaveCount(0);
    await expect(dialog.getByLabel("Why are you reopening it?")).toBeVisible();
    // Nothing moved yet: the dialog is a question, not the action.
    await dialog.getByRole("button", { name: "Keep it finished" }).click();
    await expect(dialog).toBeHidden();
  });

  test("an empty or too short reason is refused in the dialog; a real reason reopens the job", async ({ page }) => {
    await dragFinishedLeft(page);
    const dialog = page.getByTestId("reopen-dialog");
    await dialog.getByRole("button", { name: "Reopen the job" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/at least 3 characters/i).last()).toBeVisible();
    await dialog.getByLabel("Why are you reopening it?").fill("ab");
    await dialog.getByRole("button", { name: "Reopen the job" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Why are you reopening it?").fill("Cleaner is still on site, finish was tapped by mistake");
    await dialog.getByRole("button", { name: "Reopen the job" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/is open again/)).toBeVisible();
  });

  test("the reason is limited to 500 characters in the field", async ({ page }) => {
    await dragFinishedLeft(page);
    const field = page.getByTestId("reopen-dialog").getByLabel("Why are you reopening it?");
    await field.fill("x".repeat(600));
    await expect(field).toHaveValue("x".repeat(500));
  });

  /** The mock has no seeded clash for a finished job, so the first reopen answers 409 schedule_conflict (staged on the page's own fetch) and the second goes to the mock. */
  async function stageReopenClash(page: Page) {
    await page.addInitScript(() => {
      const real = window.fetch.bind(window);
      const w = window as unknown as { __reopens: Array<Record<string, unknown>> };
      w.__reopens = [];
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (method === "POST" && /\/api\/v1\/jobs\/[^/]+\/reopen$/.test(url) && typeof init?.body === "string") {
          const sent = JSON.parse(init.body) as Record<string, unknown>;
          w.__reopens.push(sent);
          if (!sent.override) {
            const at = new Date(Date.now() + 86_400_000).toISOString();
            const body = { code: "schedule_conflict", status: 409, detail: "Someone is already booked, off shift or on leave for part of this time.", overrideAllowed: true, conflicts: [{ userId: "00000000-0000-4000-8000-000000000001", userName: "Bea Guevarra", kind: "DOUBLE_BOOKED", refId: "00000000-0000-4000-8000-000000000002", startsAt: at, endsAt: at }] };
            return Promise.resolve(new Response(JSON.stringify(body), { status: 409, headers: { "content-type": "application/problem+json" } }));
          }
        }
        return real(input, init);
      };
    });
  }

  test("a reopen that clashes keeps the dialog open, names who is busy, and 'Reopen anyway' needs a reason of 5+ characters and resends the same reason with the override", async ({ page }) => {
    await stageReopenClash(page);
    await dragFinishedLeft(page);
    const dialog = page.getByTestId("reopen-dialog");
    await dialog.getByLabel("Why are you reopening it?").fill("Cleaner is still on site, finish was tapped by mistake");
    await dialog.getByRole("button", { name: "Reopen the job" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Bea Guevarra");
    const why = dialog.getByLabel("Why reopen anyway?");
    await expect(why).toBeVisible();
    await dialog.getByRole("button", { name: "Reopen anyway" }).click();
    await expect(dialog).toBeVisible();
    await why.fill("abcd");
    await dialog.getByRole("button", { name: "Reopen anyway" }).click();
    await expect(dialog).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __reopens: unknown[] }).__reopens), "a short override reason is refused in the browser").toHaveLength(1);
    await why.fill("Crew is next door, the later visit can wait");
    await dialog.getByRole("button", { name: "Reopen anyway" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/is open again/)).toBeVisible();
    const sent = await page.evaluate(() => (window as unknown as { __reopens: Array<Record<string, unknown>> }).__reopens);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ reason: "Cleaner is still on site, finish was tapped by mistake", override: { reason: "Crew is next door, the later visit can wait" } });
  });

  test("'Reopen job' in the job sheet opens the same question instead of reopening at once", async ({ page }) => {
    await page.goto("/jobs?view=board");
    const card = page.getByRole("main").getByRole("button", { name: /Finished\.$/ }).first();
    await expect(card).toBeVisible();
    await card.click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: "Reopen job" }).click();
    const dialog = page.getByTestId("reopen-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep it finished" }).click();
    await expect(dialog).toBeHidden();
    await expect(sheet.getByRole("button", { name: "Reopen job" })).toBeVisible(); // still finished
  });
});

/** A real mouse drag: press in the middle of `from`, move in steps by (dx, dy) pixels, release. */
async function mouseDrag(page: Page, from: Locator, dx: number, dy = 0) {
  const box = (await from.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 8 });
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

test.describe("with the mouse (the other tests use the keyboard)", () => {
  test("calendar: dragging a block half an hour earlier, into the job before it, opens the clash dialog, and 'Choose another time' puts it back", async ({ page }) => {
    await page.goto("/calendar");
    const rows = page.getByRole("region", { name: /Jobs by cleaner/ });
    const block = rows.getByRole("link", { name: /^Dalisay Design Studio Inc\., Regular clean, 3:15 PM – 5:15 PM, Booked/ });
    await expect(block).toBeVisible();
    // A 2 hour block is 2/13 of the day track wide: half an hour is a quarter of its width (plus the 4 px margin).
    const halfHour = ((await block.boundingBox())!.width + 4) / 4;
    await mouseDrag(page, block, -halfHour);
    const dialog = page.getByTestId("conflict-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Bea Santillan");
    await dialog.getByRole("button", { name: "Choose another time" }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(rows.getByRole("link", { name: /^Dalisay Design Studio Inc\., Regular clean, 3:15 PM – 5:15 PM, Booked/ })).toBeVisible();
  });

  test("jobs board: dragging a Booked card into Cleaning now moves it there", async ({ page }) => {
    await page.goto("/jobs?view=board");
    const card = page.getByRole("main").getByRole("button", { name: /Booked\.$/ }).first();
    await expect(card).toBeVisible();
    const customer = (await card.innerText()).split(",")[0]!.trim();
    expect(customer.length).toBeGreaterThan(2);
    const target = page.getByRole("heading", { level: 2, name: /^Cleaning now/ });
    const from = (await card.boundingBox())!;
    const to = (await target.boundingBox())!;
    await mouseDrag(page, card, to.x + to.width / 2 - (from.x + from.width / 2), to.y + 80 - (from.y + from.height / 2));
    await expect(page.getByRole("main").getByRole("button", { name: new RegExp(`^${customer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*Cleaning now\\.$`) })).toBeVisible();
  });
});
