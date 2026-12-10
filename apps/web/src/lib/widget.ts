import { api } from "@/api";
import type { WidgetConfig } from "@/api/types";

/** "Santa Aurelia=uuid,Port Marisol=uuid" */
export const parsePairs = (value: string | undefined) =>
  (value ?? "").split(",").flatMap((pair) => {
    const [name, id] = pair.split("=").map((s) => s.trim());
    return name && id ? [{ id, name }] : [];
  });

/** Null means online booking has not been set up for this build. */
export async function widgetConfig({ signal }: { signal?: AbortSignal } = {}): Promise<WidgetConfig | null> {
  if (__USE_MOCKS__) return api.demo.widget({ signal });
  const widgetKey = import.meta.env.VITE_WIDGET_KEY;
  const cities = parsePairs(import.meta.env.VITE_WIDGET_CITIES);
  const services = parsePairs(import.meta.env.VITE_WIDGET_SERVICES);
  return widgetKey && cities.length && services.length ? { widgetKey, cities, services } : null;
}
