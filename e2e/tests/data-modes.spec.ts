import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import type { PersonaKey } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

/**
 * The dev-only `?data=empty` and `?data=hostile` switches of the mock layer.
 * empty:   every screen shows the shared empty state with one next action.
 * hostile: very long names, emails, addresses and amounts must not push the layout sideways.
 */

const EMPTY_SCREENS: { name: string; path: string; persona: PersonaKey; title: RegExp; action: RegExp }[] = [
  { name: "Inquiries", path: "/leads", persona: "admin", title: /No inquiries yet/, action: /Add an inquiry/ },
  { name: "Customers", path: "/customers", persona: "admin", title: /No customers yet/, action: /Add a customer/ },
  { name: "Jobs", path: "/jobs", persona: "admin", title: /No jobs yet/, action: /Book a job/ },
  { name: "Invoices", path: "/invoices", persona: "admin", title: /No invoices yet/, action: /Create an invoice/ },
  { name: "Today", path: "/today", persona: "staff", title: /No jobs today/, action: /See all my jobs/ },
];

test.describe("?data=empty", () => {
  for (const s of EMPTY_SCREENS) {
    test.describe(s.name, () => {
      test.use({ persona: s.persona });
      test(`${s.name}: shows the shared empty state with a next action`, async ({ page }) => {
        await page.goto(`${s.path}?data=empty`);
        const main = page.getByRole("main");
        await expect(main.getByText(s.title)).toBeVisible();
        const next = main.getByRole("link", { name: s.action });
        await expect(next).toBeVisible();
        await expect(next).toBeEnabled();
        // No table rows are left over from the normal data.
        await expect(main.getByRole("row")).toHaveCount(0);
      });
    });
  }

  test.describe("cleaner view", () => {
    test.use({ persona: "staff" });
    test("Today: the heading says nothing is booked", async ({ page }) => {
      await page.goto("/today?data=empty");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Nothing booked for today/);
    });
  });

  test("Dashboard: empty business shows zero, dashes and a next action, not broken numbers", async ({ page }) => {
    await page.goto("/dashboard?data=empty");
    const main = page.getByRole("main");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Good /);
    await expect(main.getByText("Nothing to do yet")).toBeVisible();
    await expect(main.getByRole("link", { name: /See all inquiries/ })).toBeVisible();
    await expect(main.getByText("No money yet")).toBeVisible();
    await expect(main.getByText(/NaN|undefined|Infinity/)).toHaveCount(0);
  });

  test("the empty choice sticks across a reload and ?data=normal brings the demo data back", async ({ page }) => {
    await page.goto("/leads?data=empty");
    await expect(page.getByRole("main").getByText(/No inquiries yet/)).toBeVisible();
    await page.goto("/leads");
    await expect(page.getByRole("main").getByText(/No inquiries yet/)).toBeVisible();
    await page.goto("/leads?data=normal");
    await expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible();
  });
});

const WIDTHS = [360, 768, 1280] as const;
const HOSTILE_SCREENS: { name: string; path: string; persona: PersonaKey; ready: (page: Page) => Promise<void> }[] = [
  { name: "Dashboard", path: "/dashboard", persona: "admin", ready: async (p) => void (await expect(p.getByRole("heading", { level: 1 })).toHaveText(/^Good /)) },
  { name: "Inquiries", path: "/leads", persona: "admin", ready: async (p) => void (await expect(p.getByRole("main")).toContainText(/Maria Cristina/)) },
  { name: "Customers", path: "/customers", persona: "admin", ready: async (p) => void (await expect(p.getByRole("main")).toContainText(/Maria Cristina/)) },
  { name: "Jobs", path: "/jobs", persona: "admin", ready: async (p) => void (await expect(p.getByRole("main")).toContainText(/Maria Cristina/)) },
  { name: "Invoices", path: "/invoices", persona: "admin", ready: async (p) => void (await expect(p.getByRole("main")).toContainText(/Maria Cristina/)) },
  { name: "Today", path: "/today", persona: "staff", ready: async (p) => void (await expect(p.getByRole("heading", { level: 1 })).toBeVisible()) },
];

/** Elements whose box leaves the viewport on the right, ignoring anything inside a deliberately scrolling container. */
async function sidewaysOverflow(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const scrolls = (el: Element | null) => {
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && n !== document.documentElement) return true;
      }
      return false;
    };
    const bad: string[] = [];
    document.querySelectorAll("main *").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      if (r.right > vw + 1 && !scrolls(el.parentElement)) bad.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 30)}" right=${Math.round(r.right)}`);
    });
    const main = document.querySelector("main")!;
    return {
      doc: document.documentElement.scrollWidth - vw,
      main: main.scrollWidth - main.clientWidth,
      bad: bad.slice(0, 5),
    };
  });
}

test.describe("?data=hostile: no sideways overflow", () => {
  for (const s of HOSTILE_SCREENS) {
    test.describe(s.name, () => {
      test.use({ persona: s.persona });
      for (const width of WIDTHS) {
        test(`${s.name} at ${width}px`, async ({ page }) => {
          await page.setViewportSize({ width, height: 900 });
          await page.goto(`${s.path}?data=hostile`);
          await s.ready(page);
          await expect(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
          const o = await sidewaysOverflow(page);
          expect(o.doc, "page scrolls sideways").toBeLessThanOrEqual(0);
          expect(o.main, "main region scrolls sideways").toBeLessThanOrEqual(0);
          expect(o.bad, "elements leaving the viewport").toEqual([]);
        });
      }
    });
  }
});

test.describe("?data=hostile: long text is cut and the full text is one hover away", () => {
  const FULL_NAME = /Maria Cristina Fernandez-Villanueva de la Concepcion-Montemayor y Aquino-Santos/;
  // The hostile inquiry with the long spaced name sits on a later page, so the inquiries list checks the long single word.
  const CASES: [string, RegExp][] = [["/customers", FULL_NAME], ["/leads", /^(Supercalifragilisticexpialidocious){4}$/]];
  for (const [path, FULL] of CASES) {
    test(`${path}: a long name is truncated and its tooltip shows all of it`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${path}?data=hostile`);
      const cell = page.getByRole("main").getByText(FULL).locator("visible=true").first();
      await expect(cell).toBeVisible();
      const cut = await cell.evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(cut, "the name is cut with an ellipsis").toBe(true);
      // Hover the first letters: the inquiry row's action buttons cover the right part of the name on hover (defect D2).
      await cell.hover({ position: { x: 8, y: 6 } });
      await expect(page.getByRole("tooltip").getByText(FULL)).toBeVisible();
    });
  }

  // Defect: the invoice number "# INV-LIVE-1796634312807" is cut with an ellipsis on the invoice list and has no
  // title or tooltip, so the full number cannot be read. See handoffs/2026-12-10-qa-to-frontend-visual-defects.md (D1).
  // Known defect D2 (test.fail: turns red the day it is fixed, then drop test.fail): on Inquiries, the call / message / give buttons that appear on row hover are drawn over the Person
  // cell (name and service line), not at the row's right end.
  test.fail("/leads: row hover actions do not cover the person's name", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/leads?data=normal");
    const row = page.getByRole("main").getByRole("row").nth(2);
    await expect(row).toBeVisible();
    const name = row.getByText(/\w+ \w+/).first();
    await row.hover({ position: { x: 5, y: 5 } });
    const actions = row.getByRole("link", { name: /^Call / });
    await expect(actions).toBeVisible();
    const a = (await actions.boundingBox())!;
    const n = (await name.boundingBox())!;
    const overlaps = a.x < n.x + n.width && a.x + a.width > n.x && a.y < n.y + n.height && a.y + a.height > n.y;
    expect(overlaps, "row actions sit on top of the name").toBe(false);
  });

  test.fail("/invoices: a cut invoice number keeps its full text in a title or tooltip", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/invoices?data=hostile");
    const num = page.getByRole("main").getByText("# INV-LIVE-1796634312807").locator("visible=true").first();
    await expect(num).toBeVisible();
    const cut = await num.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(cut).toBe(true);
    const title = await num.evaluate((el) => el.getAttribute("title") ?? el.closest("[title]")?.getAttribute("title") ?? "");
    expect(title).toContain("INV-LIVE-1796634312807");
  });

  test("/customers: a huge lifetime value stays inside its cell and keeps the full amount in title", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/customers?data=hostile");
    const amount = page.getByRole("main").locator('span[title^="₱"]').first();
    await expect(amount).toBeVisible();
    await expect(amount).toHaveAttribute("title", /9,876,543,210/);
    const o = await sidewaysOverflow(page);
    expect(o.bad).toEqual([]);
  });
});

test.describe("jobs board on a phone", () => {
  // Known defect D3 (test.fail: turns red the day it is fixed, then drop test.fail): at 360px the board cards are
  // about 15px wider than their column and leave the screen, so the price is cut ("₱14,800.0").
  test.fail("every card stays inside its column and the viewport", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/jobs?view=board");
    await expect(page.getByRole("main").getByRole("listitem").first()).toBeVisible();
    const out = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      return [...document.querySelectorAll<HTMLElement>("main section li")]
        .filter((li) => li.getBoundingClientRect().right > Math.min(li.closest("section")!.getBoundingClientRect().right, vw) + 1)
        .slice(0, 3)
        .map((li) => (li.textContent ?? "").trim().slice(0, 30));
    });
    expect(out, "cards wider than their column").toEqual([]);
  });
});

test.describe("Today on a phone", () => {
  test.use({ persona: "staff" });
  // Known defect D4 (test.fail: turns red the day it is fixed, then drop test.fail): at 360px a time range wraps and
  // leaves "AM" or "PM" alone on the second line ("8:00 AM to 10:00 / AM").
  test.fail("a job's time range does not leave AM or PM alone on a line", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/jobs? to go/);
    const wrapped = await page.evaluate(() =>
      [...document.querySelectorAll("main *")]
        .filter((e) => e.children.length === 0 && /^\d{1,2}:\d\d [AP]M to \d{1,2}:\d\d [AP]M$/.test((e.textContent ?? "").trim()))
        .filter((e) => e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).lineHeight) * 1.5)
        .map((e) => e.textContent),
    );
    expect(wrapped, "time ranges that wrap onto two lines").toEqual([]);
  });
});

test.describe("status chips stay readable (axe color-contrast)", () => {
  const SCREENS = [
    { name: "Inquiries", path: "/leads" },
    { name: "Jobs", path: "/jobs" },
    { name: "Customers", path: "/customers" },
    { name: "Invoices", path: "/invoices" },
  ];
  for (const theme of ["light", "dark"] as const) {
    test.describe(theme, () => {
      test.use({ theme });
      for (const s of SCREENS) {
        for (const data of ["normal", "hostile"] as const) {
          test(`${s.name} (${data} data): no contrast failures`, async ({ page }) => {
            await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
            await page.goto(`${s.path}?data=${data}`);
            await (s.name === "Invoices"
              ? expect(page.getByRole("main").getByRole("button", { name: /Send reminder|Remind all overdue/ }).first()).toBeVisible()
              : expect(page.getByRole("main").getByRole("row").nth(2)).toBeVisible());
            await expect(page.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
            await page.evaluate(() => document.fonts.ready);
            await expect
              .poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length))
              .toBe(0);
            const results = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
            expect(
              results.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(" ")}: ${n.any[0]?.message ?? v.help}`)).slice(0, 5),
            ).toEqual([]);
          });
        }
      }
    });
  }
});
