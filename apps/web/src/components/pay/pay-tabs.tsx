import { MY_PAY_ROLES } from "@dispatchly/shared";
import { NavLink } from "react-router";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

/** The pay screens. Real links, so each has an address. A city manager's own pay is one of them. */
export function PayTabs() {
  const { persona } = useSession();
  const screens = [
    { to: "/pay", label: "Pay runs" },
    { to: "/pay/rules", label: "Commission rules" },
    ...(MY_PAY_ROLES.includes(persona.role) ? [{ to: "/my-pay", label: "My pay" }] : []),
  ];
  return (
    <nav aria-label="Pay screens" className="max-w-full">
      <ul className="inline-flex max-w-full gap-0.5 rounded-full bg-card p-1 shadow-xs ring-1 ring-border">
        {screens.map((s) => (
          <li key={s.to} className="min-w-0">
            <NavLink
              to={s.to}
              end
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
