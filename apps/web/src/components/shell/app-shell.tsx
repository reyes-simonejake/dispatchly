import { FlaskConical, Search } from "lucide-react";
import { useState } from "react";
import { NavLink, Outlet } from "react-router";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { labelFor, navFor } from "@/lib/nav";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { AppSidebar } from "./app-sidebar";
import { Breadcrumbs } from "./breadcrumbs";
import { CommandPalette } from "./command-palette";
import { SCENARIOS } from "./options";
import { ThemeMenu } from "./theme-menu";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function ScenarioBanner() {
  const { scenario, setScenario } = useSession();
  if (scenario === "live") return null;
  const label = SCENARIOS.find((s) => s.value === scenario)?.label;
  return (
    <div role="status" className="mx-3 flex items-center gap-2 rounded-full bg-ink px-4 py-2 text-xs text-ink-foreground sm:mx-6 lg:mx-8">
      <FlaskConical className="size-3.5 shrink-0" aria-hidden />
      <span className="font-medium">Mock scenario: {label}.</span>
      <span className="hidden opacity-80 sm:inline">Screens are showing a simulated state.</span>
      <Button variant="link" size="sm" className="ml-auto h-auto p-0 text-xs text-ink-foreground decoration-ink-foreground/50 hover:decoration-ink-foreground" onClick={() => setScenario("live")}>
        Back to live data
      </Button>
    </div>
  );
}

/** Thumb-reach tab bar for crew roles on phones; the sidebar sheet still works. */
function CrewTabBar() {
  const { persona } = useSession();
  if (persona.role !== "STAFF" && persona.role !== "SUBCONTRACTOR") return null;
  return (
    <nav aria-label="Quick" className="fixed inset-x-3 bottom-3 z-20 rounded-full bg-card p-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] shadow-pop md:hidden">
      <ul className="flex gap-1">
        {navFor(persona.role).map((item) => (
          <li key={item.id} className="flex-1">
            <NavLink
              to={item.path}
              className={({ isActive }) =>
                cn(
                  "flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-full text-xs font-medium text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  isActive && "bg-ink text-ink-foreground",
                )
              }
            >
              <item.icon className="size-5" aria-hidden />
              {labelFor(item, persona.role)}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function AppShell() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { persona } = useSession();
  const isCrew = persona.role === "STAFF" || persona.role === "SUBCONTRACTOR";

  return (
    <SidebarProvider defaultOpen={false}>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm shadow focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <AppSidebar />
      <SidebarInset>
        <header className="sticky top-0 z-10 flex h-16 shrink-0 items-center gap-2 bg-background/90 px-3 backdrop-blur sm:px-6 lg:px-8">
          <SidebarTrigger aria-label="Toggle sidebar" className="size-10 rounded-full" />
          <Breadcrumbs />
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              className="hidden h-10 w-64 justify-start gap-2 rounded-full px-3.5 text-muted-foreground sm:flex"
              onClick={() => setPaletteOpen(true)}
            >
              <Search aria-hidden />
              <span>Search or jump to…</span>
              <Kbd className="ml-auto">{isMac ? "⌘\u00a0K" : "Ctrl\u00a0K"}</Kbd>
            </Button>
            <Button variant="outline" size="icon" className="size-10 rounded-full sm:hidden" aria-label="Open command palette" onClick={() => setPaletteOpen(true)}>
              <Search aria-hidden />
            </Button>
            <ThemeMenu />
          </div>
        </header>
        <ScenarioBanner />
        <main id="main" tabIndex={-1} className={cn("flex-1 px-3 pt-4 pb-8 outline-none sm:px-6 lg:px-8", isCrew && "pb-28 md:pb-8")}>
          <div className={cn("mx-auto flex w-full flex-col gap-6", isCrew ? "max-w-2xl" : "max-w-6xl")}>
            <Outlet />
          </div>
        </main>
      </SidebarInset>
      <CrewTabBar />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </SidebarProvider>
  );
}
