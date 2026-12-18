import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test";

test.describe("mock scenarios on Inquiries", () => {
  test.describe("empty", () => {
    test.use({ scenario: "empty" });
    test("shows the empty state and the practice banner", async ({ page }) => {
      await page.goto("/leads");
      await expect(page.getByText("No inquiries yet")).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Practice view: Brand new business." })).toBeVisible();
    });
  });

  test.describe("error", () => {
    test.use({ scenario: "error" });
    test("shows a readable error with a retry button, not a blank page", async ({ page }) => {
      await page.goto("/leads");
      const alert = page.getByRole("alert").filter({ hasText: "We couldn’t load your inquiries" });
      await expect(alert).toBeVisible();
      await expect(alert.getByRole("button", { name: "Try again" })).toBeEnabled();
    });

    test("Back to normal recovers the page", async ({ page }) => {
      await page.goto("/leads");
      await expect(page.getByRole("alert").filter({ hasText: "We couldn’t load" })).toBeVisible();
      await page.getByRole("button", { name: "Back to normal" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "We couldn’t load" })).toHaveCount(0);
      await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible();
    });
  });

  test.describe("slow", () => {
    test.use({ scenario: "slow" });
    test("shows a loading state first, then the data", async ({ page }) => {
      await page.goto("/leads");
      await expect(page.getByRole("status").filter({ hasText: /^Loading/ })).toBeVisible();
      await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
    });
  });

  test("the scenario can be changed from the account menu", async ({ page }) => {
    await page.goto("/leads");
    await page.getByRole("button", { name: /^Signed in as/ }).click();
    // Keyboard only: hover-opened submenus animate and are flaky to click.
    await page.getByRole("menuitem", { name: /^Practice view:/ }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("menuitemradio", { name: /Normal day/ })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitemradio", { name: /Brand new business/ })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitemradio", { name: /Can’t connect/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "We couldn’t load your inquiries" })).toBeVisible();
  });
});

test.describe("command palette", () => {
  test("Ctrl/Cmd+K opens it, typing filters, Enter navigates", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    const dialog = page.getByRole("dialog", { name: "Search" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox").fill("invoices");
    await expect(dialog.getByRole("option", { name: /Invoices/ }).first()).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/invoices$/);
    await expect(dialog).toBeHidden();
  });

  test("Escape closes it without navigating", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Search" })).toBeHidden();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test.describe("crew", () => {
    test.use({ persona: "sub" });
    test("a partner team's palette lists only the pages it can open (no invoices)", async ({ page }) => {
      await page.goto("/today");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.keyboard.press("ControlOrMeta+k");
      const dialog = page.getByRole("dialog", { name: "Search" });
      // Partner teams no longer have "My invoices" (Phase 4a): invoices are a manager page.
      await expect(dialog.getByRole("option", { name: /My jobs/ })).toBeVisible();
      await expect(dialog.getByRole("option", { name: /Invoices/ })).toHaveCount(0);
      await expect(dialog.getByRole("option", { name: /Inquiries/ })).toHaveCount(0);
      await expect(dialog.getByRole("option", { name: /Settings/ })).toHaveCount(0);
      await expect(dialog.getByRole("option", { name: /Add an inquiry/ })).toHaveCount(0);
    });
  });
});

test.describe("Today view for a cleaner", () => {
  test.use({ persona: "staff" });

  test("starting a job opens its page and persists across a reload", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
    await expect(page.getByRole("link", { name: /Continue: checklist and photos/ })).toHaveCount(1); // one job is already in progress
    await page.getByRole("button", { name: "Start cleaning" }).first().click();
    await expect(page).toHaveURL(/\/today\/[^/]+$/);
    await expect(page.getByRole("button", { name: "I’m finished" })).toBeVisible();

    await page.goto("/today");
    await expect(page.getByRole("link", { name: /Continue: checklist and photos/ })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Start cleaning" })).toHaveCount(1);
  });

  test("finish is blocked with a reason until every required step is ticked", async ({ page }) => {
    await page.goto("/today");
    await page.getByRole("link", { name: /Continue: checklist and photos/ }).click();
    const finish = page.getByRole("button", { name: "I’m finished" });
    const reason = page.getByTestId("finish-reason");
    await expect(finish).toBeDisabled();
    await expect(reason).toContainText(/Tick the \d+ required steps? left to finish/);
    // Tick every step that says it is needed, one at a time; the reason updates after each.
    const needed = page.getByRole("listitem").filter({ hasText: "Needed before you can finish" });
    while ((await needed.count()) > 0) {
      const before = await needed.count();
      await needed.first().locator("label").click();
      await expect(needed).toHaveCount(before - 1);
    }
    await expect(reason).toHaveCount(0);
    await expect(finish).toBeEnabled();
  });

  test("finishing a job after the required steps keeps it finished after a reload", async ({ page }) => {
    await page.goto("/today");
    await page.getByRole("link", { name: /Continue: checklist and photos/ }).click();
    await expect(page.getByTestId("finish-reason")).toBeVisible(); // the job has loaded and the gate is closed
    const needed = page.getByRole("listitem").filter({ hasText: "Needed before you can finish" });
    while ((await needed.count()) > 0) {
      const before = await needed.count();
      await needed.first().locator("label").click();
      await expect(needed).toHaveCount(before - 1);
    }
    // The button opens as soon as the last tick shows, before it is saved; tap again if a very quick tap was answered "tick the steps left".
    await expect(async () => {
      const finish = page.getByRole("button", { name: "I’m finished" });
      if (await finish.isEnabled()) await finish.click();
      await expect(page.getByTestId("crew-action-bar")).toHaveCount(0, { timeout: 2_000 }); // finished: the bar goes away
    }).toPass({ timeout: 15_000 });
    await expect(page.getByText(/^Finished /)).toBeVisible();

    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 jobs to go");
  });

  test("at 11:30 one job is in progress, two are ahead and the finished one has no button", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
    await expect(page.getByRole("link", { name: /Continue: checklist and photos/ })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Start cleaning" })).toHaveCount(2);
  });

  test("the cleaner never sees a price on Today or on a job", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
    await expect(page.getByRole("main")).not.toContainText(/₱|PHP|\bVAT\b|invoice/i);
    await page.getByRole("link", { name: /Continue: checklist and photos/ }).click();
    await expect(page.getByRole("button", { name: "I’m finished" })).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(/₱|PHP|\bVAT\b|invoice/i);
  });
});

test.describe("Jobs board (owner)", () => {
  async function count(page: Page, column: string) {
    const heading = page.getByRole("heading", { level: 2, name: new RegExp(`^${column}`) });
    return Number((await heading.innerText()).replace(/\D+/g, " ").trim().split(" ").pop());
  }

  /** Picks up the first Booked card and drops it in "Cleaning now" using only the keyboard. */
  async function moveFirstBookedJobToCleaningNow(page: Page) {
    await page.goto("/jobs?view=board");
    const card = page.getByRole("main").getByRole("button", { name: /Booked\.$/ }).first();
    await expect(card).toBeVisible();
    const before = { booked: await count(page, "Booked"), now: await count(page, "Cleaning now") };

    await card.focus();
    // dnd-kit announces each step in a live region; wait for it instead of sleeping between keys.
    await page.keyboard.press("Space");
    await expect(page.getByRole("status").filter({ hasText: / is over Booked\.$/ })).toBeAttached();
    // dnd-kit measures the columns a moment after pickup and ignores arrows until then, so retry the press
    // until the announcement says the card is over the next column.
    await expect(async () => {
      await page.keyboard.press("ArrowRight");
      await expect(page.getByText(/ is over Cleaning now\.$/)).toBeAttached({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("Space");
    await expect(page.getByText(/ dropped in Cleaning now\.$/)).toBeAttached();
    return before;
  }

  test("a job can be moved to the next column with the keyboard", async ({ page }) => {
    const before = await moveFirstBookedJobToCleaningNow(page);
    await expect
      .poll(async () => [await count(page, "Booked"), await count(page, "Cleaning now")])
      .toEqual([before.booked - 1, before.now + 1]);
    await expect(page.getByText(/: Cleaning now$/)).toBeVisible();
  });

  test("a job moved to Cleaning now stays there after a reload", async ({ page }) => {
    const before = await moveFirstBookedJobToCleaningNow(page);
    await expect(page.getByText(/: Cleaning now$/)).toBeVisible(); // saved
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: /^Cleaning now/ })).toBeVisible();
    expect(await count(page, "Cleaning now")).toBe(before.now + 1);
  });
});

test.describe("responsive and keyboard basics", () => {
  test.describe("375px wide", () => {
    test.use({ viewport: { width: 375, height: 812 } });

    const noHorizontalScroll = (page: Page) =>
      page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

    test("Dashboard (owner) has no horizontal overflow", async ({ page }) => {
      await page.goto("/dashboard");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Good /);
      await expect(page.getByRole("status")).toHaveCount(0); // skeleton gone
      expect(await noHorizontalScroll(page)).toBe(true);
    });

    test.describe("cleaner", () => {
      test.use({ persona: "staff" });
      test("Today has no horizontal overflow", async ({ page }) => {
        await page.goto("/today");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
        expect(await noHorizontalScroll(page)).toBe(true);
      });
    });
  });

  test("the first Tab stop is the Skip to content link, and it moves focus to main", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
  });
});
