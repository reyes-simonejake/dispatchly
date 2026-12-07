import { test as base, expect } from "@playwright/test";
import { PERSONAS, type PersonaKey, seedSession } from "./personas";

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
    await seedSession(page, { personaId: PERSONAS[persona].id, scenario, theme });
    await use(page);
  },
});

export { expect };
