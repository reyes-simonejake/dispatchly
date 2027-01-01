import { createMemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { patchFilters } from "./filter-params";

const DRAWN = { from: "2026-10-01", to: "2026-12-30" };

describe("patchFilters", () => {
  it("keeps both dates when they are edited one straight after the other, with nothing drawn in between", () => {
    const router = createMemoryRouter([{ path: "/", element: null }]);
    const edit = (patch: Record<string, string>) => void router.navigate(`?${patchFilters(router.state.location.search, patch, DRAWN)}`, { replace: true });
    edit({ from: "2026-11-01" });
    edit({ to: "2026-11-15" });
    expect(router.state.location.search).toBe("?from=2026-11-01&to=2026-11-15");
    router.dispose();
  });

  it("starts again at page one, removes a null and keeps an emptied date", () => {
    expect(patchFilters("?page=3&city=a&state=open", { city: null, from: "" }, DRAWN).toString()).toBe("state=open&from=&to=2026-12-30");
  });
});
