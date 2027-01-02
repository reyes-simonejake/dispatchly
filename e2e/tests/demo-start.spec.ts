import { expect, test } from "@playwright/test";
import { scan, settled } from "../fixtures/axe";
import { FIXED_NOW } from "../fixtures/test";

/** A stranger's first visit: nothing stored in the browser (unlike the other specs, which start signed in as someone). */
test.beforeEach(async ({ page }) => page.clock.setFixedTime(new Date(FIXED_NOW)));

test("the first visit offers the story and the roles; after choosing, the address opens that person's home", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/start$/);
  await page.getByRole("button", { name: /^Cleaner/ }).click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("button", { name: /^Signed in as Bea Santillan/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Demo guide" })).toHaveCount(0);
  await page.goto("/");
  await expect(page).toHaveURL(/\/today$/);
});

test("the story runs from a customer's request to another city's view", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/start");
  await page.getByRole("button", { name: "Show me how it works" }).click();
  const guide = page.getByRole("region", { name: "Demo guide" });
  const next = guide.getByRole("button", { name: "Next step" });

  await expect(guide).toContainText("Step 1 of 9 · Customer");
  await page.getByRole("combobox", { name: "Type of cleaning" }).click();
  await page.getByRole("option").first().click();
  await page.getByRole("combobox", { name: "City" }).click();
  await page.getByRole("option", { name: "Santa Aurelia" }).click();
  await page.getByLabel("Your name").fill("Story Visitor");
  await page.getByLabel("Mobile number").fill("0917 555 0101");
  await page.getByRole("button", { name: "Send my request" }).click();
  await expect(page.getByText("Thanks, we have your request")).toBeVisible();

  const steps: Array<[RegExp, string]> = [
    [/\/leads$/, "Liza Mendoza"],
    [/\/quotes$/, "Liza Mendoza"],
    [/\/calendar$/, "Liza Mendoza"],
    [/\/today$/, "Bea Santillan"],
    [/\/invoices$/, "Liza Mendoza"],
    [/\/pay$/, "Ramil Bautista"],
    [/\/dashboard\/ads$/, "Ramil Bautista"],
    [/\/leads$/, "Joel Aquino"],
  ];
  for (const [i, [url, name]] of steps.entries()) {
    await next.click();
    await expect(page).toHaveURL(url);
    await expect(guide).toContainText(`Step ${i + 2} of 9`);
    await expect(page.getByRole("button", { name: new RegExp(`^Signed in as ${name}`) })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: /You can’t open the .+ page/ })).toHaveCount(0);
    if (i === 0) await expect(page.getByRole("main").getByText("Story Visitor").first()).toBeVisible();
  }
  await expect(page.getByRole("main").getByText("Imelda Navarro").first()).toBeVisible();
  await expect(page.getByText("Story Visitor")).toHaveCount(0);

  await guide.getByRole("button", { name: "Finish" }).click();
  await expect(page).toHaveURL(/\/start$/);
});

test("the guide survives a reload, goes back, and closes", async ({ page }) => {
  await page.goto("/start");
  await page.getByRole("button", { name: "Show me how it works" }).click();
  const guide = page.getByRole("region", { name: "Demo guide" });
  await guide.getByRole("button", { name: "Next step" }).click();
  await expect(page).toHaveURL(/\/leads$/);
  await page.reload();
  await expect(guide).toContainText("Step 2 of 9");
  await guide.getByRole("button", { name: "Back one step" }).click();
  await expect(page).toHaveURL(/\/book/);
  await guide.getByRole("button", { name: "Close the guide" }).click();
  await expect(guide).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [1440, 360]) {
    test(`the first page and the guide have no accessibility problems (${colorScheme}, ${width}px)`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/start");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await settled(page);
      expect(await scan(page)).toEqual([]);
      await page.getByRole("button", { name: "Show me how it works" }).click();
      await expect(page.getByLabel("Your name")).toBeVisible();
      await settled(page);
      expect(await scan(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
