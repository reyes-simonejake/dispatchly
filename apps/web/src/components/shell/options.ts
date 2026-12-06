import { Monitor, Moon, Sun } from "lucide-react";
import type { MockScenario } from "@/api/types";

export const isScenario = (v: string): v is MockScenario => v === "live" || v === "empty" || v === "error" || v === "slow";

export const SCENARIOS: ReadonlyArray<{ value: MockScenario; label: string; hint: string }> = [
  { value: "live", label: "Live data", hint: "Normal mock data" },
  { value: "empty", label: "Empty", hint: "Every list comes back empty" },
  { value: "error", label: "Server error", hint: "Every request fails" },
  { value: "slow", label: "Slow network", hint: "2.5 s per request" },
];

export const THEMES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const;
