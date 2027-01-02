import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router";
import { patchFilters } from "./filter-params";
import { type Period, type PeriodRange, periodFrom } from "./insight-period";
import { useLookups } from "./lookups";
import { useSession } from "./session";
import { useNow } from "./use-now";

/**
 * City, service and period for every report, kept in the address so a link shows the same numbers.
 * The city is the same choice as the city button in the top bar: changing either changes both.
 */
export function useInsightFilters() {
  const { persona, cityScope, setCityScope } = useSession();
  const [params, setParams] = useSearchParams();
  const lk = useLookups();
  const now = useNow();
  const pinned = persona.cityId !== null;
  const urlCity = params.get("city");
  const known = !urlCity || !lk.ready || lk.cities.some((c) => c.id === urlCity);
  /** Builds on the address bar: react-router hands its updater the last render's params, so two quick choices would lose the first. */
  const patch = (next: Record<string, string | null>) => setParams(() => patchFilters(window.location.search, next), { replace: true });

  // Keeps the address and the top bar's city in step: whichever changed last wins.
  const seen = useRef<{ url: string | null; scope: string | null } | null>(null);
  useEffect(() => {
    if (pinned || !lk.ready) return;
    const before = seen.current;
    seen.current = { url: urlCity, scope: cityScope };
    if (!before) {
      if (urlCity && known) {
        if (urlCity !== cityScope) setCityScope(urlCity);
      } else if (cityScope !== urlCity) patch({ city: cityScope });
    } else if (before.url !== urlCity) {
      if (known && urlCity !== cityScope) setCityScope(urlCity);
    } else if (before.scope !== cityScope && cityScope !== urlCity) patch({ city: cityScope });
  });

  const cityId = pinned ? persona.cityId : urlCity && known ? urlCity : cityScope;
  const serviceId = params.get("service");
  const period: Period = periodFrom(params, now);
  return {
    period,
    cityId,
    serviceId,
    /** Only someone who sees more than one city gets to choose. */
    canPickCity: !pinned,
    setCity: (id: string | null) => {
      setCityScope(id);
      patch({ city: id });
    },
    setService: (id: string | null) => patch({ service: id }),
    setRange: (range: PeriodRange) =>
      // Choosing your own dates starts from the ones on screen.
      patch(range === "custom" ? { range, from: period.from, to: period.to } : { range: range === "30d" ? null : range, from: null, to: null }),
    setDates: (from: string, to: string) => patch({ range: "custom", from, to }),
    query: { from: period.from, to: period.to, ...(cityId ? { cityId } : {}), ...(serviceId ? { serviceId } : {}) },
  };
}
export type InsightFilters = ReturnType<typeof useInsightFilters>;
