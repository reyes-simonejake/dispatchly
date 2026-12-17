/**
 * The "Add customer" sheet against the real API, with the list of customers still on its way.
 *
 * DEFECT (frontend): a sheet opened while the customers list is loading closes by itself, and what was typed is lost,
 * the moment the list lands. The header (and the sheet it owns) is built in two places of the screen, one for the
 * loading state and one for the loaded state, so React replaces it. On a slow connection or a busy API a person who
 * is quick enough loses their typing; in CI it failed about 1 run in 30 (the sheet was gone before "Add customer"
 * could be pressed). Handoff: handoffs/2026-12-17-qa-to-frontend-add-customer-sheet.md.
 *
 * `test.fail`: this passes while the defect exists and turns red the day it is fixed. Then remove the marker.
 */
import { expect, test } from "@playwright/test";
import { API_URL, newContext, signIn, USERS } from "../fixtures/real";

test.fail("the Add customer sheet stays open and keeps what was typed when the customer list lands", async ({ browser }) => {
  const context = await newContext(browser);
  const page = await context.newPage();
  await signIn(page, USERS.managerA, "/leads");
  // The list is fetched a page at a time. Latency on the second page (simulated here) keeps the list "loading"
  // after the first page has arrived, which is how it looks on a slow connection.
  await context.route(new RegExp(`^${API_URL}/customers\\?.*page=2`), async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    await route.continue();
  });
  await page.getByRole("link", { name: /Customers/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
  await page.getByRole("button", { name: "Add customer" }).click();
  const name = page.getByRole("dialog").getByLabel("Name or company");
  await name.fill("Typed while the list loads");
  // The list has landed.
  await expect(page.getByRole("table", { name: "Customers" })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 5_000 });
  await expect(name).toHaveValue("Typed while the list loads", { timeout: 5_000 });
  await context.close();
});
