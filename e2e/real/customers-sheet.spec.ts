/**
 * The "Add customer" sheet against the real API, with the list of customers still on its way (fixed in PR #87).
 *
 * It used to close by itself, and the typing was lost, the moment the list landed (the header that owns the sheet was built in the loading
 * branch and again in the loaded branch of the screen). Handoff: handoffs/2026-12-17-qa-to-frontend-add-customer-sheet.md.
 * The list request is held at a gate, not delayed, and the test does not look for the table by role: a modal sheet hides what is behind it.
 */
import { expect, test } from "@playwright/test";
import { API_URL, newContext, signIn, USERS } from "../fixtures/real";

test("the Add customer sheet stays open and keeps what was typed when the customer list lands", async ({ browser }) => {
  const context = await newContext(browser);
  const page = await context.newPage();
  await signIn(page, USERS.managerA, "/leads");
  // The list request is held at the door until the sheet is open and typed in, then released: "the list is still loading, then lands". A gate
  // (not a delay, and not "page 2": the seed has fewer than 100 customers in a city, so there is only one page) keeps it exact on any machine.
  const firstPage = new RegExp(`^${API_URL}/customers\\?.*page=1(&|$)`);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await context.route(firstPage, async (route) => {
    await gate;
    await route.continue();
  });
  const landed = page.waitForResponse((r) => firstPage.test(r.url()));
  await page.getByRole("link", { name: /Customers/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
  await page.getByRole("button", { name: "Add customer" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a customer" });
  const name = sheet.getByLabel("Name or company");
  await name.fill("Typed while the list loads");
  release();
  expect((await landed).status()).toBe(200);
  // The list has landed. (Not the table by role: a modal sheet hides what is behind it from role queries.)
  await expect(page.getByText(/^\d+ to \d+ of \d+ customers$/)).toBeVisible();
  await expect(sheet).toBeVisible();
  await expect(name).toHaveValue("Typed while the list loads");
  await context.close();
});
