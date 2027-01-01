import { NavLink, useSearchParams } from "react-router";
import { cn } from "@/lib/utils";

const SCREENS = [
  { to: "/dashboard", label: "Overview", end: true },
  { to: "/dashboard/ads", label: "Ads", end: false },
  { to: "/dashboard/operations", label: "Jobs and crew", end: false },
  { to: "/dashboard/money", label: "Money owed", end: false },
];
const FILTERS = ["city", "service", "range", "from", "to"];

/** The four dashboard screens. Real links, and the chosen city, service and period come along. */
export function InsightTabs() {
  const [params] = useSearchParams();
  const kept = new URLSearchParams([...params].filter(([k]) => FILTERS.includes(k))).toString();
  return (
    <nav aria-label="Dashboard screens" className="max-w-full overflow-x-auto rounded-full">
      <ul className="inline-flex gap-0.5 rounded-full bg-card p-1 shadow-xs ring-1 ring-border">
        {SCREENS.map((s) => (
          <li key={s.to}>
            <NavLink
              to={{ pathname: s.to, search: kept }}
              end={s.end}
              className={({ isActive }) =>
                cn(
                  "flex h-8 items-center rounded-full px-2.5 text-[13px] font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset motion-reduce:transition-none pointer-coarse:h-11 sm:px-4 sm:text-sm",
                  isActive ? "bg-ink text-ink-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )
              }
            >
              {s.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
