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

/** The next person signs in on the same screen, without a reload (a reload would clear memory anyway). */
async function signInNextPerson(page: Page, email: string) {
  const [login] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${API_URL}/auth/login` && r.request().method() === "POST"),
    submitSignIn(page, email),
  ]);
  expect(login.status()).toBe(200);
  // Owners and managers land on the dashboard: nothing of the last person's address may come with them.
  await expect(page.getByRole("heading", { level: 1, name: /^Good (morning|afternoon|evening), Liza$/ })).toBeVisible();
  await expect(page).toHaveURL(`${WEB_URL}/dashboard`);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // And the inbox, opened without a reload, starts clean.
  await page.getByRole("navigation").getByRole("link", { name: "Inquiries" }).first().click();
  await expect(inbox(page)).toBeVisible();
  await expect(page).not.toHaveURL(/[?&](q|open)=/);
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("after signing out, the next person starts clean: no search text and no address left over", async ({ page }) => {
  // F4 (fixed by PR #49)
  await signIn(page, USERS.managerSessions);
  await expect(inbox(page)).toBeVisible();
  await page.getByRole("searchbox").fill("zzqa-f4");
  await expect(page).toHaveURL(/q=zzqa-f4/);
  await page.getByRole("button", { name: /Tess Lumibao/ }).click();
  await page.getByText("Sign out").click();
  await expect(signInScreen(page)).toBeVisible();
  await expect(page).not.toHaveURL(/[?&](q|open)=/);
  await signInNextPerson(page, USERS.managerErrors);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("zzqa-f4");
});

test("when a session ends with an inquiry open, a different person who signs in next does not inherit it", async ({ page, request }) => {
  const list = await request.get(`${API_URL}/leads?pageSize=1`, { headers: bearer(await apiToken(request, USERS.managerSessions)) });
  const [first] = ((await list.json()) as { items: Array<{ id: string }> }).items;
  await signIn(page, USERS.managerSessions, `/leads?q=zzqa-f4&open=${first!.id}`);
  await expect(page.getByRole("dialog")).toBeVisible();
  const everywhere = await request.post(`${API_URL}/auth/logout-all`, { headers: bearer(await apiToken(request, USERS.managerSessions)) });
  expect(everywhere.status()).toBe(204);
  await expect(signInScreen(page)).toBeVisible({ timeout: 30_000 });
  await signInNextPerson(page, USERS.managerErrors);
});
