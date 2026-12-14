/** Failure states against the real API, and two web defects found on it. */
import { expect, type Page, test } from "@playwright/test";
import { API_URL, newContext, onAddress, signIn, USERS, visitor } from "../fixtures/real";

const HANDOFF = "handoffs/2026-12-12-qa-to-frontend-real-api.md";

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
    await context.close();
  });

  test("the hourly refusal says how long to wait", () => {
    // BUG (backend): the database limit answers 429 without Retry-After (and CORS does not expose that header),
    // so the form tells the visitor to wait "about a minute" when it is up to an hour.
    test.fail(true, "429 from the per-device limit has no Retry-After");
    expect(retryAfter).toBeTruthy();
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
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible();
});

test("a partner team's home screen is one they may open", async ({ page, context }) => {
  await onAddress(context);
  // BUG (frontend): real mode sends every role to /leads, which refuses a partner team; "Go to your home screen"
  // links back to the same refusal.
  test.fail(true, `partner team lands on a permission-denied loop, ${HANDOFF}`);
  await signIn(page, USERS.subcontractor, "/");
  await expect(page.getByRole("heading", { level: 1, name: "Inquiries" })).toBeVisible();
  await expect(page.getByText("You can’t open the Inquiries page")).toHaveCount(0, { timeout: 2_000 });
});
