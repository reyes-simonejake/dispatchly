import { test as base, expect } from "@playwright/test";
import { PERSONAS, type PersonaKey, seedSession } from "./personas";

export const FIXED_NOW = "2026-12-07T11:30:00+08:00";

type Scenario = "live" | "empty" | "error" | "slow";

interface Options {
  persona: PersonaKey;
  scenario: Scenario;
  theme: "light" | "dark" | undefined;
}

/** `test.use({ persona: "staff" })` acts as that demo persona from the first paint. */
export const test = base.extend<Options>({
  persona: ["admin", { option: true }],
  scenario: ["live", { option: true }],
  theme: [undefined, { option: true }],
  page: async ({ page, persona, scenario, theme }, use) => {
    // The mock API moves jobs with the real clock (live.ts) and seeds data relative to "now".
    // Freeze Date at 11:30 Manila time (timers keep running): one cleaner job is mid-clean, two are still ahead.
    await page.clock.setFixedTime(new Date(FIXED_NOW));
    await seedSession(page, { personaId: PERSONAS[persona].id, scenario, theme });
    await use(page);
  },
});

export { expect };
