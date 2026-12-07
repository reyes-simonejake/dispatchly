import type { Page } from "@playwright/test";
import { PERSONAS, type PersonaKey } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

/** Rail link names for the current role, main group first, then utilities. */
async function railLinks(page: Page): Promise<string[]> {
  const links = page.getByRole("navigation", { name: /^(Main|Utilities)$/ }).getByRole("link");
  await expect(links.first()).toBeVisible();
  return links.evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim() ?? ""));
}

const HEADING: Record<PersonaKey, RegExp> = {
  admin: /^Good (morning|afternoon|evening), Ramil$/,
  aurelia: /^Good (morning|afternoon|evening), Liza$/,
  marisol: /^Good (morning|afternoon|evening), Joel$/,
  staff: /^(\d+ jobs? to go|You’re all done for today)$/,
  sub: /^(\d+ jobs? to go|You’re all done for today)$/,
};

for (const key of Object.keys(PERSONAS) as PersonaKey[]) {
  const p = PERSONAS[key];

  test.describe(`${p.name} (${key})`, () => {
    test.use({ persona: key });

    test("lands on the right home screen with the right heading", async ({ page }) => {
      await page.goto("/");
      await expect(page).toHaveURL(new RegExp(`${p.home}$`));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(HEADING[key]);
      await expect(page.getByRole("link", { name: p.nav[0]!, exact: true }).first()).toHaveAttribute("aria-current", "page");
    });

    test("sees exactly the nav items for the role", async ({ page }) => {
      await page.goto("/");
      expect(await railLinks(page)).toEqual(p.nav);
    });

    test("is signed in as the persona", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("button", { name: new RegExp(`^Signed in as ${p.name}`) })).toBeVisible();
    });
  });
}

test.describe("role switcher", () => {
  test("switching persona moves to that role's home screen and nav", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.getByRole("button", { name: /^Signed in as Ramil Bautista/ }).click();
    await page.getByRole("menuitemradio", { name: /Bea Santillan/ }).click();
    await expect(page).toHaveURL(/\/today$/);
    expect(await railLinks(page)).toEqual(PERSONAS.staff.nav);

    await page.getByRole("button", { name: /^Signed in as Bea Santillan/ }).click();
    await page.getByRole("menuitemradio", { name: /Liza Mendoza/ }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await railLinks(page)).toEqual(PERSONAS.aurelia.nav);
  });

  test("the chosen persona survives a reload", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /^Signed in as Ramil Bautista/ }).click();
    await page.getByRole("menuitemradio", { name: /Silangan Crew/ }).click();
    await expect(page).toHaveURL(/\/today$/);
    await page.reload();
    await expect(page.getByRole("button", { name: /^Signed in as Silangan Crew/ })).toBeVisible();
  });
});
