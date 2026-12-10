import { Menu } from "lucide-react";
import { useState } from "react";
import { NavLink } from "react-router";
import { iconButtonClass } from "@/components/common/icon-button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { labelFor, navFor } from "@/lib/nav";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { ScopeSwitcher } from "./scope-switcher";

/** Below md the rail becomes a menu sheet with labels. */
export function MobileNav() {
  const { persona } = useSession();
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger aria-label="Open menu" className={iconButtonClass("lg", "glass text-foreground hover:bg-(--glass-bg-strong) md:hidden")}>
        <Menu aria-hidden />
      </SheetTrigger>
      <SheetContent side="left" className="max-w-xs">
        <SheetHeader>
          <SheetTitle>Menu</SheetTitle>
          <SheetDescription className="sr-only">Go to a screen</SheetDescription>
        </SheetHeader>
        {/* The top bar has no room for the city picker on small phones, so it lives here. */}
        <div className="px-3 empty:hidden sm:hidden">
          <ScopeSwitcher />
        </div>
        <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
          <ul className="flex min-h-full flex-col gap-1">
            {navFor(persona.role).map((item) => (
              // Settings sits apart at the bottom, as it does in the desktop rail.
              <li key={item.id} className={cn(item.group === "utility" && "mt-auto")}>
                {item.group === "utility" ? <Separator className="mb-2" /> : null}
                <NavLink
                  to={item.path}
                  onClick={() => setOpen(false)}
                  className={({ isActive }) =>
                    cn(
                      "flex h-12 shrink-0 items-center gap-3 rounded-full px-3 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-5",
                      isActive ? "bg-ink text-ink-foreground" : "text-foreground hover:bg-muted",
                    )
                  }
                >
                  <item.icon aria-hidden />
                  {labelFor(item, persona.role)}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </SheetContent>
    </Sheet>
  );
}
