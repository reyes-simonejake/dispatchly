import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { queries } from "@/api/queries";
import { useSession } from "./session";

export interface Lookups {
  ready: boolean;
  city: (id: string) => string;
  service: (id: string) => string;
  person: (id: string | null) => string | null;
  cities: Array<{ id: string; name: string }>;
  services: Array<{ id: string; name: string }>;
  people: Array<{ id: string; name: string; workingWindows?: Array<{ startsAt: string; endsAt: string }> }>;
}

/**
 * Reference names (cities, services, people) as lookups, so table columns can sort,
 * search and export by name. Unknown ids read as a neutral label, never a raw id.
 */
export function useLookups(): Lookups {
  const { persona } = useSession();
  const { data } = useQuery(queries.reference(persona.id));
  return useMemo(() => {
    const cities = new Map(data?.cities.map((c) => [c.id, c.name]));
    const services = new Map(data?.services.map((s) => [s.id, s.name]));
    const people = new Map(data?.people.map((p) => [p.id, p.name]));
    return {
      ready: Boolean(data),
      city: (id) => cities.get(id) ?? "Unknown city",
      service: (id) => services.get(id) ?? "Unknown service",
      person: (id) => (id === null ? null : (people.get(id) ?? "Another team member")),
      cities: data?.cities ?? [],
      services: data?.services ?? [],
      people: data?.people ?? [],
    };
  }, [data]);
}
