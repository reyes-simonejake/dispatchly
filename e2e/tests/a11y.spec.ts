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
  await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible();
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
    name: "Today",
    path: "/today",
    persona: "staff",
    ready: async (page) => {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(/jobs? to go/);
      await expect(page.getByRole("button", { name: "Hold to finish" })).toBeVisible();
    },
  },
];

/**
 * Violations already handed to frontend (handoffs/2026-12-07-qa-to-frontend-a11y.md). The "no new violations"
 * tests skip these rule ids so a regression elsewhere (contrast, names, landmarks) still fails the build.
 * The strict tests below are test.fixme until frontend fixes them; then delete KNOWN and the fixme.
 */
const KNOWN_RULES = ["definition-list", "dlitem", "label-content-name-mismatch", "aria-required-attr"];

/** A scan with a readable failure message: rule, impact, and the first few offending nodes. */
async function scan(page: Page, skip: string[] = []) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .disableRules(skip)
    .analyze();
  return results.violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.length,
    targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
  }));
}

async function open(page: Page, screen: Screen, theme: "light" | "dark") {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
  await page.goto(screen.path);
  await screen.ready(page);
  await expect(page.locator("html")).toHaveClass(theme === "dark" ? /dark/ : /^(?!.*dark).*$/);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`accessibility (axe, WCAG 2.2 AA) in ${theme} mode`, () => {
    test.use({ theme });
    for (const screen of SCREENS) {
      test.describe(screen.name, () => {
        test.use({ persona: screen.persona });

        test(`${screen.name}: no violations beyond the known, handed-off ones`, async ({ page }) => {
          await open(page, screen, theme);
          expect(await scan(page, KNOWN_RULES)).toEqual([]);
        });

        // Handoff: handoffs/2026-12-07-qa-to-frontend-a11y.md
        test.fixme(`${screen.name}: no violations at all`, async ({ page }) => {
          await open(page, screen, theme);
          expect(await scan(page)).toEqual([]);
        });
      });
    }
  });
}
