import type { Page } from "@playwright/test";
import { PERSONAS, type PersonaKey } from "../fixtures/personas";
import { expect, test } from "../fixtures/test";

const DENIED_TITLE = /You can’t open the .+ page/;

/** Calls the mock API from inside the page, acting as the given persona (the mock reads x-demo-persona). */
async function api<T>(page: Page, path: string, personaId: string): Promise<{ status: number; body: T }> {
  // The mock API is a service worker: wait until the app has rendered so it is active.
  await page.getByRole("heading", { level: 1 }).waitFor();
  return page.evaluate(
    async ([p, id]) => {
      const res = await fetch(p!, { headers: { "x-demo-persona": id!, accept: "application/json" } });
      return { status: res.status, body: (await res.json().catch(() => null)) as never };
    },
    [path, personaId],
  );
}

const DENIED: Array<[PersonaKey, string, string]> = [
  ["sub", "/leads", "Inquiries"],
  ["sub", "/customers", "Customers"],
  ["sub", "/invoices", "Invoices"],
  ["sub", "/dashboard", "Dashboard"],
  ["aurelia", "/settings", "Settings"],
  ["marisol", "/settings", "Settings"],
  ["staff", "/invoices", "Invoices"],
  ["staff", "/leads", "Inquiries"],
];

test.describe("deep links show the permission-denied state", () => {
  for (const [key, path, title] of DENIED) {
    test.describe(`${PERSONAS[key].name}`, () => {
      test.use({ persona: key });
      test(`${path}`, async ({ page }) => {
        await page.goto(path);
        await expect(page).toHaveURL(new RegExp(`${path}$`));
        const denied = page.getByRole("alert").filter({ hasText: DENIED_TITLE });
        await expect(denied).toBeVisible();
        await expect(denied).toContainText(`${title} page`);
        await expect(denied.getByRole("link", { name: "Go to your home screen" })).toHaveAttribute("href", PERSONAS[key].home);
      });
    });
  }

  test.describe("every route a role may not use, per the access map", () => {
    for (const key of ["aurelia", "staff", "sub"] as const) {
      test.describe(PERSONAS[key].name, () => {
        test.use({ persona: key });
        for (const path of PERSONAS[key].denied) {
          test(`${path} is denied`, async ({ page }) => {
            await page.goto(path);
            await expect(page.getByRole("alert").filter({ hasText: DENIED_TITLE })).toBeVisible();
          });
        }
      });
    }
  });

  test("the owner can open Settings (not denied)", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: DENIED_TITLE })).toHaveCount(0);
  });
});

test.describe("partner team never sees internal pricing", () => {
  test.use({ persona: "sub" });

  test("the Jobs page shows jobs but no peso amounts", async ({ page }) => {
    await page.goto("/jobs");
    await expect(page.getByRole("heading", { level: 1, name: "My jobs" })).toBeVisible();
    // Wait for real content, not the skeleton: at least one job row or card is rendered.
    await expect(page.getByRole("main").getByText(/Silangan|clean|Clean|tenancy|Carpet/).first()).toBeVisible();
    await expect(page.getByRole("status")).toHaveCount(0);
    await expect(page.getByRole("main")).not.toContainText("₱");
    await expect(page.getByRole("columnheader", { name: "Price" })).toHaveCount(0);
  });

  test("the Today view shows no peso amounts", async ({ page }) => {
    await page.goto("/today");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/jobs? to go|all done for today/);
    await expect(page.getByRole("main")).not.toContainText("₱");
  });

  test("the API omits priceMinor for the partner team but not for the owner", async ({ page }) => {
    await page.goto("/today");
    const sub = await api<Array<Record<string, unknown>>>(page, "/api/jobs", PERSONAS.sub.id);
    expect(sub.status).toBe(200);
    expect(sub.body.length).toBeGreaterThan(0);
    expect(sub.body.every((j) => !("priceMinor" in j))).toBe(true);
    const admin = await api<Array<Record<string, unknown>>>(page, "/api/jobs", PERSONAS.admin.id);
    expect(admin.body.some((j) => typeof j.priceMinor === "number")).toBe(true);
  });

  test("a partner team only gets its own jobs from the API", async ({ page }) => {
    await page.goto("/today");
    const res = await api<Array<{ assigneeId: string }>>(page, "/api/jobs", PERSONAS.sub.id);
    expect(res.body.every((j) => j.assigneeId === PERSONAS.sub.id)).toBe(true);
  });
});

test.describe("control: the owner does see pesos on Jobs (so the check above can fail)", () => {
  test("Jobs shows ₱ amounts to the owner", async ({ page }) => {
    await page.goto("/jobs");
    await expect(page.getByRole("main").getByText("₱").first()).toBeVisible();
  });
});

test.describe("city scoping: a manager sees only their own city", () => {
  async function customerNames(page: Page): Promise<string[]> {
    await page.goto("/customers");
    const rows = page.getByRole("main").getByRole("row");
    await expect(rows.nth(2)).toBeVisible();
    return rows.evaluateAll((els) => els.slice(1).map((el) => (el.textContent ?? "").trim()).filter(Boolean));
  }

  test.describe("Santa Aurelia manager", () => {
    test.use({ persona: "aurelia" });
    test("sees a city pill locked to Santa Aurelia and only Santa Aurelia customers", async ({ page }) => {
      const names = await customerNames(page);
      expect(names.length).toBeGreaterThan(0);
      await expect(page.getByLabel("City: Santa Aurelia. You can only see this city.")).toBeVisible();
      // Customers list is not contaminated by the other city's rows.
      const wren = await api<Array<{ name: string }>>(page, "/api/customers", PERSONAS.marisol.id);
      for (const c of wren.body) expect(names.join("\n")).not.toContain(c.name);
    });
  });

  test.describe("Port Marisol manager", () => {
    test.use({ persona: "marisol" });
    test("sees a city pill locked to Port Marisol and none of Santa Aurelia's customers", async ({ page }) => {
      const names = await customerNames(page);
      expect(names.length).toBeGreaterThan(0);
      await expect(page.getByLabel("City: Port Marisol. You can only see this city.")).toBeVisible();
      const ash = await api<Array<{ name: string }>>(page, "/api/customers", PERSONAS.aurelia.id);
      for (const c of ash.body) expect(names.join("\n")).not.toContain(c.name);
    });
  });

  test.describe("API contract (runs against the mock now; point at the real API later)", () => {
    test.use({ persona: "aurelia" });
    // Invoices moved to the versioned API (Phase 4a): the path is /api/v1/invoices and the body is { items, total }.
    const ENTITIES = [
      { entity: "customers", path: "/api/customers", rows: (b: unknown) => b as Array<{ cityId: string }> },
      { entity: "leads", path: "/api/leads", rows: (b: unknown) => b as Array<{ cityId: string }> },
      { entity: "jobs", path: "/api/jobs", rows: (b: unknown) => b as Array<{ cityId: string }> },
      { entity: "invoices", path: "/api/v1/invoices", rows: (b: unknown) => (b as { items: Array<{ cityId: string }> }).items },
      { entity: "staff", path: "/api/staff", rows: (b: unknown) => b as Array<{ cityId: string }> },
    ] as const;
    for (const { entity, path, rows } of ENTITIES) {
      test(`${entity}: a manager asking for another city still gets only their own`, async ({ page }) => {
        await page.goto("/dashboard");
        const own = await api<unknown>(page, path, PERSONAS.aurelia.id);
        const forged = await api<unknown>(page, `${path}?cityId=city-port-marisol`, PERSONAS.aurelia.id);
        expect(own.status).toBe(200);
        expect(forged.status).toBe(200);
        expect(rows(own.body).length).toBeGreaterThan(0);
        expect(rows(forged.body)).toHaveLength(rows(own.body).length);
        expect(new Set(rows(forged.body).map((r) => r.cityId))).toEqual(new Set(["city-santa-aurelia"]));
      });
    }

    test("the two managers' lead lists share no ids", async ({ page }) => {
      await page.goto("/dashboard");
      const a = await api<Array<{ id: string }>>(page, "/api/leads", PERSONAS.aurelia.id);
      const w = await api<Array<{ id: string }>>(page, "/api/leads", PERSONAS.marisol.id);
      expect(w.body.length).toBeGreaterThan(0);
      const ids = new Set(a.body.map((l) => l.id));
      expect(w.body.some((l) => ids.has(l.id))).toBe(false);
    });

    test("an owner can narrow to one city; a manager can't see settings via the API", async ({ page }) => {
      await page.goto("/dashboard");
      const settings = await api(page, "/api/settings", PERSONAS.aurelia.id);
      expect(settings.status).toBe(403);
      const owner = await api<Array<{ cityId: string }>>(page, "/api/leads?cityId=city-port-marisol", PERSONAS.admin.id);
      expect(new Set(owner.body.map((l) => l.cityId))).toEqual(new Set(["city-port-marisol"]));
    });
  });

  test.describe("owner view", () => {
    test("the owner's city pill defaults to all cities and can narrow it", async ({ page }) => {
      await page.goto("/leads");
      const pill = page.getByRole("button", { name: /^City: All cities/ });
      await expect(pill).toBeVisible();
      await pill.click();
      await page.getByRole("menuitemradio", { name: "Port Marisol" }).click();
      await expect(page.getByRole("button", { name: /^City: Port Marisol/ })).toBeVisible();
    });
  });
});
