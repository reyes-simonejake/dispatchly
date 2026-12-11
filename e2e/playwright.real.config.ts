/**
 * Opt-in project against the REAL API (mock layer off). Not part of `pnpm e2e`.
 *
 *   DATABASE_URL=... REDIS_URL=... pnpm --filter @dispatchly/e2e e2e:real
 *
 * Needs: a migrated AND seeded Postgres, a Redis, and a built API (`pnpm --filter @dispatchly/api... build`).
 * See e2e/README.md.
 */
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { API_PORT, API_URL, CITY, COMPANY_SLUG, SERVICE, WEB_PORT, WEB_URL, WIDGET_KEY } from "./fixtures/real";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The real-API e2e project needs ${name}. See e2e/README.md.`);
  return value;
};
/** Fresh per run unless given: never a literal in the repo. */
const secret = (name: string) => process.env[name] ?? randomBytes(48).toString("base64");

export default defineConfig({
  testDir: "./real",
  // One worker, in order: the sign-in and public-form rate limits are per address.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["html", { open: "never", outputFolder: "test-results/real-report" }], ["list"]] : "list",
  outputDir: "test-results/real",
  globalTimeout: 10 * 60_000,
  // The inbox polls every 10 s.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: WEB_URL,
    timezoneId: "Asia/Manila",
    locale: "en-PH",
    trace: "retain-on-failure",
  },
  projects: [{ name: "real-api", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    {
      command: "node dist/main.js",
      // REAL_API_DIR points at another checkout's apps/api (for example a PR branch) to test it with this web app.
      cwd: process.env.REAL_API_DIR ?? fileURLToPath(new URL("../apps/api", import.meta.url)),
      url: `${API_URL}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
      env: {
        NODE_ENV: "test",
        PORT: String(API_PORT),
        DATABASE_URL: required("DATABASE_URL"),
        REDIS_URL: required("REDIS_URL"),
        CORS_ORIGINS: WEB_URL,
        LOGIN_DEFAULT_COMPANY_SLUG: COMPANY_SLUG,
        QUEUE_WORKER_ENABLED: "true",
        // Tests give each browser context its own X-Forwarded-For (fixtures/real.ts).
        TRUST_PROXY: "1",
        JWT_ACCESS_SECRET: secret("JWT_ACCESS_SECRET"),
        JWT_REFRESH_SECRET: secret("JWT_REFRESH_SECRET"),
      },
    },
    {
      command: `pnpm --filter @dispatchly/web exec vite --port ${WEB_PORT} --strictPort`,
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: "ignore",
      stderr: "pipe",
      env: {
        VITE_USE_MOCKS: "false",
        VITE_API_URL: API_URL,
        VITE_WIDGET_KEY: WIDGET_KEY,
        VITE_WIDGET_CITIES: `Santa Aurelia=${CITY.santaAurelia},Port Marisol=${CITY.portMarisol}`,
        VITE_WIDGET_SERVICES: `Deep Clean=${SERVICE.deepClean}`,
      },
    },
  ],
});
