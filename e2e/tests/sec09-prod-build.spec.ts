import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

/**
 * SEC-09: a production build (no VITE_USE_MOCKS) must not ship the demo mock layer, and `?data=` must do nothing there.
 *
 * Builds apps/web into its default dist/ (gitignored) without the mock flag, inspects the output, serves it with
 * `vite preview` and opens it with `?data=empty`. No API is running, so the app shows its signed-out or error state;
 * the point is that the mock switch is not honoured.
 *
 * Exact CI command for the static part (same assertions, no browser):
 *   env -u VITE_USE_MOCKS pnpm --filter @dispatchly/web exec vite build \
 *     && test ! -e apps/web/dist/mockServiceWorker.js \
 *     && ! grep -rlE 'setupWorker|dispatchly\.mock-data-mode|x-demo-persona' apps/web/dist/assets
 */
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "web");
const DIST = join(WEB, "dist");
const PORT = Number(process.env.E2E_PREVIEW_PORT ?? Number(process.env.E2E_PORT ?? 5199) + 1);
const ORIGIN = `http://127.0.0.1:${PORT}`;

test.describe.configure({ mode: "serial" });
test.skip(!!process.env.BASE_URL, "builds locally; not meaningful against a deployed BASE_URL");

let preview: ChildProcess | undefined;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const env = { ...process.env };
  delete env.VITE_USE_MOCKS;
  delete env.VITE_API_URL;
  execFileSync("pnpm", ["exec", "vite", "build"], { cwd: WEB, env, stdio: "pipe" });
  preview = spawn("pnpm", ["exec", "vite", "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { cwd: WEB, env, stdio: "ignore" });
  await expect
    .poll(async () => (await fetch(ORIGIN).catch(() => null))?.ok ?? false, { timeout: 60_000 })
    .toBe(true);
});

test.afterAll(() => {
  preview?.kill();
});

test("the build has no service worker script, no setupWorker and no mock-data switch", () => {
  expect(existsSync(join(DIST, "mockServiceWorker.js"))).toBe(false);
  const js = readdirSync(join(DIST, "assets"))
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(join(DIST, "assets", f), "utf8"))
    .join("\n");
  expect(js).not.toContain("setupWorker");
  expect(js).not.toContain("dispatchly.mock-data-mode");
  expect(js).not.toContain("x-demo-persona");
});

test("the server does not serve a mock service worker script", async () => {
  const res = await fetch(`${ORIGIN}/mockServiceWorker.js`);
  const body = await res.text();
  expect(body).not.toContain("PACKAGE_VERSION");
  expect(body).not.toContain("INTEGRITY_CHECKSUM");
});

test("?data=empty and ?data=hostile are ignored: nothing is stored and no worker is registered", async ({ page }) => {
  for (const mode of ["empty", "hostile"]) {
    await page.goto(`${ORIGIN}/dashboard?data=${mode}`);
    await expect(page.locator("#root")).not.toBeEmpty();
    const state = await page.evaluate(async () => ({
      mode: localStorage.getItem("dispatchly.mock-data-mode"),
      db: Object.keys(localStorage).filter((k) => k.startsWith("dispatchly.mock-db")),
      workers: (await navigator.serviceWorker.getRegistrations()).length,
    }));
    expect(state).toEqual({ mode: null, db: [], workers: 0 });
  }
});
