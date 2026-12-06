import { useQuery } from "@tanstack/react-query";
import { queries } from "@/api/queries";
import type { Reference } from "@/api/types";
import { useSession } from "@/lib/session";

/**
 * Reference lookups for table cells, so column definitions stay static. `select`
 * picks one name, so a cell re-renders only when that name changes.
 */
function useName(pick: (ref: Reference) => string | undefined) {
  const { persona } = useSession();
  return useQuery({ ...queries.reference(persona.id), select: pick }).data;
}

export function CityName({ id }: { id: string }) {
  return <>{useName((r) => r.cities.find((c) => c.id === id)?.name) ?? "…"}</>;
}

export function ServiceName({ id }: { id: string }) {
  return <>{useName((r) => r.services.find((s) => s.id === id)?.name) ?? "…"}</>;
}

export function PersonName({ id }: { id: string | null }) {
  const name = useName((r) => (id === null ? undefined : (r.people.find((p) => p.id === id)?.name ?? "Another team member")));
  if (id === null) return <span className="text-muted-foreground">Unassigned</span>;
  return <>{name ?? "…"}</>;
}
