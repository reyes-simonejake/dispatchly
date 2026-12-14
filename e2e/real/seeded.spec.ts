/** The seeded demo data must be openable through the real API, not only the leads this suite creates. */
import { expect, test } from "@playwright/test";
import { API_URL, apiToken, bearer, USERS } from "../fixtures/real";

test("every seeded inquiry in a city manager's list opens", async ({ request }) => {
  // BUG (backend or db): GET /leads/:id answers 500 (ZodError, candidates[n].openLeads missing) for the routing
  // decisions the seed wrote (58 of 60 in San Isidoro and Tanaw Bay), so the demo inbox rows cannot be opened.
  // handoffs/2026-12-14-qa-to-backend-db-real-api-followup.md
  test.fail(true, "seeded routing decisions have no candidates[].openLeads, so the lead detail is a 500");
  const headers = bearer(await apiToken(request, USERS.managerSessions));
  const list = await request.get(`${API_URL}/leads?pageSize=100`, { headers });
  const { items } = (await list.json()) as { items: Array<{ id: string }> };
  expect(items.length).toBeGreaterThan(10);
  const statuses = new Set<number>();
  for (const { id } of items) statuses.add((await request.get(`${API_URL}/leads/${id}`, { headers })).status());
  expect([...statuses]).toEqual([200]);
});
