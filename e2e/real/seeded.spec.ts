/** The seeded demo data must be openable through the real API, not only the leads this suite creates. */
import { expect, test } from "@playwright/test";
import { API_URL, apiToken, bearer, USERS } from "../fixtures/real";

test("every seeded inquiry in a city manager's list opens", async ({ request }) => {
  // Regression guard for D1 (fixed in PR #56): GET /leads/:id was a 500 for the seeded routing decisions.
  const headers = bearer(await apiToken(request, USERS.managerSessions));
  const list = await request.get(`${API_URL}/leads?pageSize=100`, { headers });
  const { items } = (await list.json()) as { items: Array<{ id: string }> };
  expect(items.length).toBeGreaterThan(10);
  const statuses = new Set<number>();
  for (const { id } of items) statuses.add((await request.get(`${API_URL}/leads/${id}`, { headers })).status());
  expect([...statuses]).toEqual([200]);
});
