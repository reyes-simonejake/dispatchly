import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import type { PersonaKey } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

/**
 * Readiness waits only. The first page load of a run is cold (the dev server transforms the app, the mock worker
 * starts) and on a CI runner that took more than the 7 s default of `expect`, so the Inquiries rows were reported
 * missing although the page was only slow. 30 s is a ceiling for "the content has arrived"; the waits still
 * return the moment it has. The axe assertion itself is untouched.
 */
const loaded = expect.configure({ timeout: 30_000 });

interface Screen {
  name: string;
  path: string;
  persona: PersonaKey;
  /** Resolves when real content (not a skeleton) is on screen. */
  ready: (page: Page) => Promise<void>;
}

const rowsLoaded = async (page: Page) => {
  await loaded(page.getByRole("main").getByRole("row").nth(2)).toBeVisible();
  await loaded(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
};

const SCREENS: Screen[] = [
  {
    name: "Dashboard",
    path: "/dashboard",
    persona: "admin",
    ready: async (page) => {
      await loaded(page.getByRole("heading", { level: 1 })).toHaveText(/^Good /);
      await loaded(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
      await loaded(page.getByRole("main").getByRole("img").first()).toBeVisible();
    },
  },
  { name: "Inquiries", path: "/leads", persona: "admin", ready: rowsLoaded },
  { name: "Invoices", path: "/invoices", persona: "admin", ready: async (page) => {
      await loaded(page.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible();
      await loaded(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
      // The segment tab with its count and the first invoice row are on screen once the list has loaded.
      await loaded(page.getByRole("main").getByRole("button", { name: /^All, \d+ invoices?$/ })).toBeVisible();
      await loaded(page.getByRole("main").getByRole("button", { name: /^INV-\d{6}/ }).first()).toBeVisible();
    } },
  { name: "Payments", path: "/invoices/payments", persona: "admin", ready: async (page) => {
      await loaded(page.getByRole("heading", { level: 1, name: "Payments" })).toBeVisible();
      await loaded(page.getByRole("list", { name: "Payment list" }).getByRole("listitem").first()).toBeVisible();
    } },
  { name: "Check the books", path: "/invoices/books", persona: "admin", ready: async (page) => {
      await loaded(page.getByRole("list", { name: "Checked invoices" }).getByRole("listitem").first()).toBeVisible();
      await loaded(page.getByRole("list", { name: "Open items" }).getByRole("listitem").first()).toBeVisible();
      await loaded(page.getByRole("status").filter({ hasText: /^Loading|Finding the invoice/ })).toHaveCount(0);
    } },
  {
    name: "Quotes",
    path: "/quotes",
    persona: "admin",
    ready: async (page) => {
      await expect(page.getByRole("heading", { level: 1, name: "Quotes" })).toBeVisible();
      await expect(page.getByRole("button", { name: "New quote" })).toBeVisible();
      await rowsLoaded(page);
    },
  },
  {
    name: "Today",
    path: "/today",
    persona: "staff",
    ready: async (page) => {
      await loaded(page.getByRole("heading", { level: 1 })).toHaveText(/jobs? to go/);
      await loaded(page.getByRole("button", { name: "Start cleaning" }).first()).toBeVisible();
    },
  },
];

/** A scan with a readable failure message: rule, impact, and the first few offending nodes. */
async function scan(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return results.violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.length,
    targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
  }));
}

/**
 * Axe reads computed colours, so a scan taken while an element is mid-fade (or before the web font swaps in)
 * can report a contrast failure that is gone a frame later. Wait until fonts are loaded and no animation or
 * transition is running, then scan. This is a state wait, not a sleep.
 */
async function settled(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length))
    .toBe(0);
}

async function open(page: Page, screen: Screen, theme: "light" | "dark") {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
  await page.goto(screen.path);
  await screen.ready(page);
  await expect(page.locator("html")).toHaveClass(theme === "dark" ? /dark/ : /^(?!.*dark).*$/);
  await settled(page);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`accessibility (axe, WCAG 2.2 AA) in ${theme} mode`, () => {
    test.use({ theme });
    // Room for a cold first load (see `loaded`): goto, readiness and the scan together.
    test.describe.configure({ timeout: 90_000 });
    for (const screen of SCREENS) {
      test.describe(screen.name, () => {
        test.use({ persona: screen.persona });

        test(`${screen.name}: no violations at all`, async ({ page }) => {
          await open(page, screen, theme);
          expect(await scan(page)).toEqual([]);
        });
      });
    }
  });
}
