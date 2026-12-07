import { useSearchParams } from "react-router";
import type { DashboardRange } from "@/api/types";

export const RANGE_OPTIONS: Array<{ value: DashboardRange; label: string }> = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "month", label: "This month" },
];

const isRange = (v: string | null): v is DashboardRange => RANGE_OPTIONS.some((o) => o.value === v);

/** The dashboard period, kept in the URL (?range=) so a shared link shows the same numbers. 30 days is the default. */
export function useDashboardRange() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("range");
  const range: DashboardRange = isRange(raw) ? raw : "30d";
  const setRange = (next: DashboardRange) =>
    setParams((p) => (next === "30d" ? p.delete("range") : p.set("range", next), p), { replace: true });
  return [range, setRange] as const;
}
