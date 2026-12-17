import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import type { PersonaKey } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

interface Screen {
  name: string;
  path: string;
  persona: PersonaKey;
  /** Resolves when real content (not a skeleton) is on screen. */
  ready: (page: Page) => Promise<void>;
}

const rowsLoaded = async (page: Page) => {
  // The first load of a screen on a cold dev server can take longer than the default 7 s (flaked once in CI on Inquiries).
  await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
};

const SCREENS: Screen[] = [
  {
    name: "Dashboard",
    path: "/dashboard",
    persona: "admin",
    ready: async (page) => {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Good /);
      await expect(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
      await expect(page.getByRole("main").getByRole("img").first()).toBeVisible();
    },
  },
  { name: "Inquiries", path: "/leads", persona: "admin", ready: rowsLoaded },
  { name: "Invoices", path: "/invoices", persona: "admin", ready: async (page) => {
      await expect(page.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
      await expect(page.getByRole("main").getByRole("button", { name: /Send reminder|Remind all overdue/ }).first()).toBeVisible();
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
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(/jobs? to go/);
      await expect(page.getByRole("button", { name: "Start cleaning" }).first()).toBeVisible();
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
