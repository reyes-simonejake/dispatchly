import type { Page } from "@playwright/test";

export type PersonaKey = "admin" | "aurelia" | "marisol" | "staff" | "sub";

/** Demo personas from apps/web/src/mocks/fixtures.ts and the nav access map in apps/web/src/lib/nav.ts. */
export interface PersonaSpec {
  id: string;
  name: string;
  firstName: string;
  home: "/dashboard" | "/today";
  /** Rail links, in order, as their accessible names. */
  nav: string[];
  /** Routes this role must not open. */
  denied: string[];
  cityName: string | null;
}

export const PERSONAS: Record<PersonaKey, PersonaSpec> = {
  admin: {
    id: "usr-morgan",
    name: "Ramil Bautista",
    firstName: "Ramil",
    home: "/dashboard",
    nav: ["Dashboard", "Inquiries", "Quotes", "Calendar", "Jobs", "Customers", "Invoices", "Pay", "Team", "Settings"],
    denied: ["/my-pay"],
    cityName: null,
  },
  aurelia: {
    id: "usr-dana",
    name: "Liza Mendoza",
    firstName: "Liza",
    home: "/dashboard",
    nav: ["Dashboard", "Inquiries", "Quotes", "Calendar", "Jobs", "Customers", "Invoices", "Pay", "Team"],
    denied: ["/settings", "/today"],
    cityName: "Santa Aurelia",
  },
  marisol: {
    id: "usr-theo",
    name: "Joel Aquino",
    firstName: "Joel",
    home: "/dashboard",
    nav: ["Dashboard", "Inquiries", "Quotes", "Calendar", "Jobs", "Customers", "Invoices", "Pay", "Team"],
    denied: ["/settings", "/today"],
    cityName: "Port Marisol",
  },
  staff: {
    id: "usr-rosa",
    name: "Bea Santillan",
    firstName: "Bea",
    home: "/today",
    nav: ["Today", "My jobs", "My pay"],
    denied: ["/dashboard", "/leads", "/customers", "/invoices", "/quotes", "/staff", "/settings", "/pay", "/pay/rules"],
    cityName: "Santa Aurelia",
  },
  sub: {
    id: "usr-fernhollow",
    name: "Silangan Crew",
    firstName: "Silangan",
    home: "/today",
    nav: ["Today", "My jobs", "My pay"],
    denied: ["/dashboard", "/leads", "/calendar", "/customers", "/invoices", "/quotes", "/staff", "/settings", "/pay", "/pay/rules"],
    cityName: "Santa Aurelia",
  },
};

/**
 * Seeds localStorage before the app boots: acts as the persona, optionally sets a mock
 * scenario, and marks the first-visit tour done so it never covers the page.
 * Runs once per tab (guarded by sessionStorage), so a test can switch persona or
 * scenario in the UI and reload without being reset.
 */
export async function seedSession(page: Page, opts: { personaId: string; scenario?: "live" | "empty" | "error" | "slow"; theme?: "light" | "dark" }) {
  await page.addInitScript((o) => {
    if (sessionStorage.getItem("qa.seeded")) return;
    sessionStorage.setItem("qa.seeded", "1");
    localStorage.setItem("dispatchly.tour-done", "1");
    localStorage.setItem("dispatchly.persona", o.personaId);
    if (o.scenario) localStorage.setItem("dispatchly.mock-scenario", o.scenario);
    if (o.theme) localStorage.setItem("dispatchly.theme", o.theme);
  }, opts);
}
