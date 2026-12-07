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
    test("a partner team's palette lists only the pages it can open", async ({ page }) => {
      await page.goto("/today");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.keyboard.press("ControlOrMeta+k");
      const dialog = page.getByRole("dialog", { name: "Search" });
      await expect(dialog.getByRole("option", { name: /My invoices/ })).toBeVisible();
      await expect(dialog.getByRole("option", { name: /Inquiries/ })).toHaveCount(0);
      await expect(dialog.getByRole("option", { name: /Settings/ })).toHaveCount(0);
      await expect(dialog.getByRole("option", { name: /Add an inquiry/ })).toHaveCount(0);
    });
  });
});

test.describe("Today view for a cleaner", () => {
  test.use({ persona: "staff" });

  // BUG: starting a job before its scheduled time is undone by the very next refetch (mock live.ts reverts
  // IN_PROGRESS to SCHEDULED when start > now). Handoff: handoffs/2026-12-07-qa-to-frontend-start-job-reverts.md
  test.fixme("starting a job persists across a reload", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
    const holds = page.getByRole("button", { name: "Hold to finish" });
    await expect(holds).toHaveCount(1); // one job is already in progress
    await page.getByRole("button", { name: "Start cleaning" }).first().click();
    await expect(page.getByText("Job started")).toBeVisible(); // saved
    await expect(holds).toHaveCount(2);

    await page.reload();
    await expect(page.getByRole("button", { name: "Hold to finish" })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Start cleaning" })).toHaveCount(1);
  });

  test("holding the finish button with the mouse finishes the job", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
    // The label changes while holding, so match every state of the button rather than one name.
    const hold = page.getByRole("button").filter({ hasText: /^(Hold to finish|Keep holding)/ });
    await hold.hover();
    await page.mouse.down();
    await expect(hold).toContainText("Keep holding");
    // Once the hold time has passed the job is finished and its button goes away.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 jobs to go");
    await page.mouse.up();
    await expect(page.getByText("Job finished")).toBeVisible(); // saved: a reload before this would drop the request

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 jobs to go");
  });

  test("letting go early cancels: nothing is finished", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
    // The label changes while holding, so match every state of the button rather than one name.
    const hold = page.getByRole("button").filter({ hasText: /^(Hold to finish|Keep holding)/ });
    await hold.hover();
    await page.mouse.down();
    await expect(hold).toContainText("Keep holding");
    await page.mouse.up(); // released well before the hold time has elapsed
    await expect(page.getByRole("button", { name: "Hold to finish" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
  });

  test("holding Space on the focused button finishes the job (keyboard)", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
    await page.getByRole("button", { name: "Hold to finish" }).focus();
    await page.keyboard.down("Space");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 jobs to go");
    await page.keyboard.up("Space");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 jobs to go");
  });

  test("at 11:30 one job is in progress, two are ahead and the finished one has no button", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("3 jobs to go");
    await expect(page.getByRole("button", { name: "Hold to finish" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Start cleaning" })).toHaveCount(2);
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

  // BUG: the move is reverted on the next refetch/reload because the job starts later today (mock live.ts).
  // Handoff: handoffs/2026-12-07-qa-to-frontend-start-job-reverts.md
  test.fixme("a job moved to Cleaning now stays there after a reload", async ({ page }) => {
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
