/**
 * Data and helpers for the real-API project (playwright.real.config.ts). Everything here is the fictional seed
 * (prisma/seed.ts): ids and the widget key are derived the same way the seed derives them, so nothing is copied
 * from a running database.
 */
import { createHash, randomInt } from "node:crypto";
import { type APIRequestContext, type Browser, type BrowserContext, type BrowserContextOptions, expect, type Page } from "@playwright/test";

export const API_PORT = Number(process.env.REAL_API_PORT ?? 3399);
export const WEB_PORT = Number(process.env.REAL_WEB_PORT ?? 5398);
export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;

const sha1 = (value: string) => createHash("sha1").update(value).digest("hex");

/** Same derivation as `uid()` in prisma/seed.ts. */
function seedId(kind: string, n: number): string {
  const h = sha1(`dispatchly-seed:${kind}:${n}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Public by design (it is in the booking page of every build). */
export const WIDGET_KEY = `wk_${sha1("dispatchly-seed:widget-key").slice(0, 32)}`;
// The seed numbers cities and services by their position in its lists.
export const CITY = { santaAurelia: seedId("city", 0), portMarisol: seedId("city", 1) };
export const SERVICE = { deepClean: seedId("service", 1) };

export const COMPANY_SLUG = "lumbayan-demo";

/** The one demo password every seeded user shares (documented in prisma/README.md; demo data only). */
export const PASSWORD = process.env.SEED_PASSWORD ?? "demo-password";

export const USERS = {
  /** The owner: sees every city. */
  admin: "rommel.guevarra.1@example.test",
  /** City manager of Santa Aurelia. */
  managerA: "gina.fajardo.2@example.test",
  /** City manager of Port Marisol: must never see Santa Aurelia records. */
  managerB: "dodong.pangilinan.3@example.test",
  /** City manager of Tanaw Bay: used by the session tests, which sign the account out everywhere. */
  managerSessions: "tess.lumibao.5@example.test",
  /** City manager of San Isidoro: used by the failure-state tests. */
  managerErrors: "liza.katigbak.4@example.test",
  subcontractor: "dindo.bautista.20@example.test",
} as const;

/** Santa Aurelia cleaners, by the name the inbox shows. */
export const STAFF_A: Record<string, string> = {
  "Bea Guevarra": "bea.guevarra.6@example.test",
  "Liza Manalastas": "liza.manalastas.7@example.test",
  "Rommel Imperial": "rommel.imperial.8@example.test",
  "Ronnie Lumibao": "ronnie.lumibao.9@example.test",
};

/** A new fictional visitor each run, so reruns on one database never hit the duplicate guard. */
export function visitor(label: string) {
  const n = String(randomInt(1_000_000, 9_999_999));
  return {
    name: `${label} Qa${n}`,
    phone: `0999 ${n.slice(0, 3)} ${n.slice(3)}`,
    email: `qa.${n}@example.test`,
    campaign: `qa-campaign-${n}`,
    gclid: `qa-click-${n}`,
    /** The public form limits per address + browser, so each visitor is its own browser. */
    userAgent: `dispatchly-e2e/${n}`,
  };
}

export async function submitSignIn(page: Page, email: string, password: string = PASSWORD) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Signs in through the screen and returns the login response, so tests can use the tokens. */
export async function signIn(page: Page, email: string, path = "/leads"): Promise<{ accessToken: string; refreshToken: string }> {
  await page.goto(path);
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${API_URL}/auth/login` && r.request().method() === "POST"),
    submitSignIn(page, email),
  ]);
  expect(response.status(), `sign in as ${email}`).toBe(200);
  return (await response.json()) as { accessToken: string; refreshToken: string };
}

/** A token straight from the API, for negative tests that bypass the screens. */
export async function apiToken(request: APIRequestContext, email: string): Promise<string> {
  const response = await request.post(`${API_URL}/auth/login`, { data: { email, password: PASSWORD, companySlug: COMPANY_SLUG } });
  expect(response.status(), `sign in as ${email}`).toBe(200);
  return ((await response.json()) as { accessToken: string }).accessToken;
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/**
 * The API runs with TRUST_PROXY=1 here, so the address it rate-limits is the one in X-Forwarded-For. Every browser
 * context gets its own, which keeps the per-address limits (sign-in, public form) from leaking between tests
 * and between reruns.
 */
export const randomAddress = () => `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}`;

export async function onAddress(context: BrowserContext, address: string = randomAddress()): Promise<BrowserContext> {
  await context.route(`${API_URL}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": address } }));
  throttleCpu(context);
  return context;
}

/**
 * Opt-in: `E2E_CPU_THROTTLE=10` slows every page of the context down 10 times (Chrome DevTools CPU throttling), to see how a test behaves on a slow
 * CI runner. Unset or 1 does nothing.
 */
function throttleCpu(context: BrowserContext) {
  const rate = Number(process.env.E2E_CPU_THROTTLE ?? 1);
  if (!(rate > 1)) return;
  context.on("page", (page) => {
    void context
      .newCDPSession(page)
      .then((cdp) => cdp.send("Emulation.setCPUThrottlingRate", { rate }))
      .catch(() => undefined);
  });
}

export async function newContext(browser: Browser, options: BrowserContextOptions = {}): Promise<BrowserContext> {
  return onAddress(await browser.newContext(options));
}
