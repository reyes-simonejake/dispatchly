/** Real sign-in: errors, refresh, expiry, reuse and sign out. No fixed sleeps: the inbox polls every 10 s. */
import { expect, type Page, test } from "@playwright/test";
import { API_URL, apiToken, bearer, onAddress, signIn, submitSignIn, USERS, WEB_URL } from "../fixtures/real";

test.beforeEach(async ({ context }) => {
  await onAddress(context);
});

const inbox = (page: Page) => page.getByRole("heading", { level: 1, name: "Inquiries" });
const signInScreen = (page: Page) => page.getByRole("heading", { name: "Sign in" });

/** The next inbox request is answered "access token expired", once, as the API does after 10 minutes. */
async function expireAccessTokenOnce(page: Page) {
  let done = false;
  await page.route(`${API_URL}/leads?**`, async (route) => {
    if (done || route.request().method() !== "GET") return route.continue();
    done = true;
    await route.fulfill({
      status: 401,
      headers: { "access-control-allow-origin": WEB_URL },
      contentType: "application/problem+json",
      body: JSON.stringify({ status: 401, code: "token_expired", title: "Unauthorized" }),
    });
  });
}

test("a wrong password says so, keeps the email and stores nothing", async ({ page }) => {
  await page.goto("/leads");
  await submitSignIn(page, USERS.managerSessions, "not-the-password");
  await expect(page.getByRole("alert").filter({ hasText: "That email and password don’t match." })).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue(USERS.managerSessions);
  await expect(page.getByLabel("Password")).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toMatch(/eyJ|accessToken|refreshToken/);
});

test("an expired access token is refreshed without the user noticing", async ({ page }) => {
  const tokens = await signIn(page, USERS.managerSessions);
  await expect(inbox(page)).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(tokens.refreshToken);
  const refreshed = page.waitForResponse((r) => r.url() === `${API_URL}/auth/refresh` && r.request().method() === "POST", { timeout: 30_000 });
  await expireAccessTokenOnce(page);
  const response = await refreshed;
  expect(response.status()).toBe(200);
  const next = (await response.json()) as { refreshToken: string };
  expect(next.refreshToken).not.toBe(tokens.refreshToken);
  await page.waitForResponse((r) => r.url().startsWith(`${API_URL}/leads?`) && r.status() === 200, { timeout: 30_000 });
  await expect(inbox(page)).toBeVisible();
});

test("a session ended elsewhere returns to sign-in with the reason", async ({ page, request }) => {
  await signIn(page, USERS.managerSessions);
  await expect(inbox(page)).toBeVisible();
  const everywhere = await request.post(`${API_URL}/auth/logout-all`, { headers: bearer(await apiToken(request, USERS.managerSessions)) });
  expect(everywhere.status()).toBe(204);
  await expect(signInScreen(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("status").filter({ hasText: "Your sign-in ended" })).toBeVisible();
});

test("a refresh token used twice signs the user out with a warning", async ({ page, request }) => {
  const tokens = await signIn(page, USERS.managerSessions);
  await expect(inbox(page)).toBeVisible();
  // Someone else uses the token first.
  expect((await request.post(`${API_URL}/auth/refresh`, { data: { refreshToken: tokens.refreshToken } })).status()).toBe(200);
  await expireAccessTokenOnce(page);
  await expect(page.getByRole("status").filter({ hasText: "used somewhere else" })).toBeVisible({ timeout: 30_000 });
});

test("signing out kills the refresh token", async ({ page, request }) => {
  const tokens = await signIn(page, USERS.managerSessions);
  await page.getByRole("button", { name: /Tess Lumibao/ }).click();
  const [out] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${API_URL}/auth/logout` && r.request().method() === "POST"),
    page.getByText("Sign out").click(),
  ]);
  expect(out.status()).toBe(204);
  await expect(signInScreen(page)).toBeVisible();
  expect((await request.post(`${API_URL}/auth/refresh`, { data: { refreshToken: tokens.refreshToken } })).status()).toBe(401);
});
