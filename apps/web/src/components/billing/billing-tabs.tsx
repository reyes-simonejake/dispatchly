import { NavLink } from "react-router";
import { cn } from "@/lib/utils";

const SCREENS = [
  { to: "/invoices", label: "Invoices", end: true },
  { to: "/invoices/payments", label: "Payments", end: false },
  { to: "/invoices/books", label: "Check the books", end: false },
];

/** The three money screens: what is billed, what came in, and whether the two agree. Real links, so each has an address. */
export function BillingTabs() {
  return (
    <nav aria-label="Money screens" className="max-w-full">
      <ul className="inline-flex max-w-full gap-0.5 rounded-full bg-card p-1 shadow-xs ring-1 ring-border">
        {SCREENS.map((s) => (
          <li key={s.to} className="min-w-0">
            <NavLink
              to={s.to}
              end={s.end}
              className={({ isActive }) =>
                cn(
                  "flex h-8 items-center rounded-full px-3 text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none pointer-coarse:h-11 sm:px-4",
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
