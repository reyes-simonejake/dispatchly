import type { Page } from "@playwright/test";

export type PersonaKey = "admin" | "ashmoor" | "wrenfield" | "staff" | "sub";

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
    name: "Morgan Ashby",
    firstName: "Morgan",
    home: "/dashboard",
    nav: ["Dashboard", "Inquiries", "Calendar", "Jobs", "Customers", "Invoices", "Team", "Settings"],
    denied: [],
    cityName: null,
  },
  ashmoor: {
    id: "usr-dana",
    name: "Dana Whitlock",
    firstName: "Dana",
    home: "/dashboard",
    nav: ["Dashboard", "Inquiries", "Calendar", "Jobs", "Customers", "Invoices", "Team"],
    denied: ["/settings", "/today"],
    cityName: "Ashmoor",
  },
  wrenfield: {
    id: "usr-theo",
    name: "Theo Marchetti",
    firstName: "Theo",
    home: "/dashboard",
    nav: ["Dashboard", "Inquiries", "Calendar", "Jobs", "Customers", "Invoices", "Team"],
    denied: ["/settings", "/today"],
    cityName: "Wrenfield",
  },
  staff: {
    id: "usr-rosa",
    name: "Rosa Quill",
    firstName: "Rosa",
    home: "/today",
    nav: ["Today", "My schedule", "My jobs"],
    denied: ["/dashboard", "/leads", "/customers", "/invoices", "/staff", "/settings"],
    cityName: "Ashmoor",
  },
  sub: {
    id: "usr-fernhollow",
    name: "Fernhollow Crew",
    firstName: "Fernhollow",
    home: "/today",
    nav: ["Today", "My jobs", "My invoices"],
    denied: ["/dashboard", "/leads", "/calendar", "/customers", "/staff", "/settings"],
    cityName: "Ashmoor",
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
