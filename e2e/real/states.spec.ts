/** Failure states against the real API, and two web defects found on it. */
import { expect, type Page, test } from "@playwright/test";
import { API_URL, newContext, onAddress, signIn, USERS, visitor } from "../fixtures/real";

async function fillBooking(page: Page, name: string, phone: string) {
  await page.getByRole("combobox", { name: "Type of cleaning" }).click();
  await page.getByRole("option", { name: "Deep Clean" }).click();
  await page.getByRole("combobox", { name: "City" }).click();
  await page.getByRole("option", { name: "Port Marisol" }).click();
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Mobile number").fill(phone);
}

test.describe("the public form limit", () => {
  test.describe.configure({ mode: "serial" });
  let retryAfter: string | undefined;

  test("the sixth request in an hour from one address is refused, kindly, and nothing typed is lost", async ({ browser }) => {
    const person = visitor("Limit");
    const context = await newContext(browser, { userAgent: person.userAgent });
    const page = await context.newPage();
    await page.goto("/book");
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i += 1) {
      await fillBooking(page, `${person.name} ${i}`, person.phone.replace(/.$/, String(i)));
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url() === `${API_URL}/leads` && r.request().method() === "POST"),
        page.getByRole("button", { name: "Send my request" }).click(),
      ]);
      statuses.push(response.status());
      if (response.status() === 429) retryAfter = response.headers()["retry-after"];
      else await page.getByRole("button", { name: "Send another request" }).click();
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
    await expect(page.getByRole("alert").filter({ hasText: "What you typed is still here." })).toBeVisible();
    await expect(page.getByLabel("Your name")).toHaveValue(`${person.name} 6`);
    // The wait is the one the API sent (an hour at most), not "about a minute".
    await expect(page.getByRole("alert").filter({ hasText: /try again in (about )?\d+ (minutes?|hours?)/i })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "about a minute" })).toHaveCount(0);
    await context.close();
  });

  test("the hourly refusal says how long to wait", () => {
    // B3 (fixed by PR #48): the per-device hourly 429 carries the seconds left; the form says it in plain words.
    expect(Number(retryAfter)).toBeGreaterThan(0);
    expect(Number(retryAfter)).toBeLessThanOrEqual(3600);
  });
});

test("when the API cannot be reached, the screen says so and offers a retry that works", async ({ page, context }) => {
  await onAddress(context);
  await signIn(page, USERS.managerErrors);
  await expect(page.getByRole("heading", { level: 1, name: "Inquiries" })).toBeVisible();
  await page.route(`${API_URL}/**`, (route) => route.abort("connectionrefused"));
  await page.getByRole("link", { name: /Customers/ }).first().click();
  await expect(page.getByText("We couldn’t load your customers")).toBeVisible({ timeout: 30_000 });
  await page.unroute(`${API_URL}/**`);
  // The live pill offers a retry too, so the one in the page body is the one meant here.
  await page.getByRole("main").getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible();
});

test("when the API goes away the live pill says Offline and Try again brings it back", async ({ page, context }) => {
  await onAddress(context);
  await signIn(page, USERS.managerErrors);
  await expect(page.getByRole("heading", { level: 1, name: "Inquiries" })).toBeVisible();
  const pill = page.getByRole("status").filter({ hasText: "Offline" });
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
  await page.route(`${API_URL}/**`, (route) => route.abort("connectionrefused"));
  // F3 (fixed by PR #49): the inbox polls every 10 s; the next poll fails and the pill must not keep saying "Live".
  await expect(pill).toBeVisible({ timeout: 40_000 });
  await expect(pill.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByText("Live", { exact: true })).toHaveCount(0);
  await page.unroute(`${API_URL}/**`);
  await pill.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Offline", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
});

test("a partner team lands on its Today page (Phase 3), sees no price, and can sign out", async ({ page, context }) => {
  await onAddress(context);
  // Before Phase 3 a role with no screens landed on /welcome (F1, fixed by PR #49). The partner team now has the crew view.
  await signIn(page, USERS.subcontractor, "/");
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText(/You can’t open the .* page/)).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText(/₱|PHP|VAT|invoice/i);
  await page.getByRole("button", { name: /^Signed in as/ }).click();
  await page.getByText("Sign out").click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
