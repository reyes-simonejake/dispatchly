import { Monitor, Moon, Sun } from "lucide-react";
import type { MockScenario } from "@/api/types";

export const isScenario = (v: string): v is MockScenario => v === "live" || v === "empty" || v === "error" || v === "slow";

export const SCENARIOS: ReadonlyArray<{ value: MockScenario; label: string; hint: string }> = [
  { value: "live", label: "Normal day", hint: "Everything working as usual" },
  { value: "empty", label: "Brand new business", hint: "No customers or jobs yet" },
  { value: "error", label: "Can’t connect", hint: "What you see when something breaks" },
  { value: "slow", label: "Slow internet", hint: "Pages take a few seconds to load" },
];

export const THEMES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "Same as my device", icon: Monitor },
] as const;
