import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 5199);
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [["html", { open: "never" }], ["list"]] : "list",
  globalTimeout: 15 * 60_000,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  use: {
    baseURL,
    // Fixed zone and locale so formatted times and the frozen clock are the same on every machine.
    timezoneId: "Asia/Manila",
    locale: "en-PH",
    trace: "on-first-retry",
    screenshot: "off",
    video: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  // The web app runs against its in-browser mock API (MSW). Skipped when BASE_URL points at a running deployment.
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: `pnpm --filter @dispatchly/web dev --port ${PORT} --strictPort`,
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        stdout: "ignore",
        stderr: "pipe",
      },
});
