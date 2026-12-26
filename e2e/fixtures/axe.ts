import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** A scan with a readable failure message: rule, impact, and the first few offending nodes. */
export async function scan(page: Page) {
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
export async function settled(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length))
    .toBe(0);
}
