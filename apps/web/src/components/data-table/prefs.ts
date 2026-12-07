import { useStoredState } from "@/lib/use-stored-state";

export type Density = "roomy" | "compact";

/** Row spacing, shared by every table. */
export const useDensity = () => useStoredState<Density>("dispatchly.table-density", "roomy");

/** Column widths in px the user dragged, per table. */
export const useColumnWidths = (table: string) => useStoredState<Record<string, number>>(`dispatchly.table-widths.${table}`, {});
