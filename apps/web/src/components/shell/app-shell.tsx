import { FlaskConical, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, NavLink, Outlet } from "react-router";
import { iconButtonClass } from "@/components/common/icon-button";
import { Button } from "@/components/ui/button";
import { LiveIndicator } from "@/components/common/live-indicator";
import { Kbd } from "@/components/ui/kbd";
import { homePath, labelFor, navFor } from "@/lib/nav";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { CommandPalette } from "./command-palette";
import { MobileNav } from "./mobile-nav";
import { Notifications } from "./notifications";
import { SCENARIOS } from "./options";
import { Rail } from "./rail";
import { UserMenu } from "./role-switcher";
import { ScopeSwitcher } from "./scope-switcher";
import { ShortcutsDialog, useShortcutsKey } from "./shortcuts";
import { shouldAutoStartTour, Tour } from "./tour";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function ScenarioBanner() {
  const { scenario, setScenario } = useSession();
  if (scenario === "live") return null;
  const label = SCENARIOS.find((s) => s.value === scenario)?.label;
  return (
    <div role="status" className="mb-6 flex items-center gap-2 rounded-full bg-ink px-4 py-2 text-xs text-ink-foreground">
      <FlaskConical className="size-3.5 shrink-0" aria-hidden />
      <span className="font-medium">Practice view: {label}.</span>
      <span className="hidden opacity-80 sm:inline">This is a preview, not your real numbers.</span>
      <Button variant="link" className="ml-auto h-auto p-0 text-xs text-ink-foreground decoration-ink-foreground/50 hover:decoration-ink-foreground" onClick={() => setScenario("live")}>
        Back to normal
      </Button>
    </div>
  );
}

/** Thumb-reach tab bar for crew roles on phones. */
function CrewTabBar() {
  const { persona } = useSession();
  if (persona.role !== "STAFF" && persona.role !== "SUBCONTRACTOR") return null;
  return (
    <nav aria-label="Quick" className="fixed right-[max(0.75rem,env(safe-area-inset-right))] bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-20 rounded-full glass p-1.5 shadow-pop md:hidden">
      <ul className="flex gap-1">
        {navFor(persona.role).map((item) => (
          <li key={item.id} className="flex-1">
            <NavLink
              to={item.path}
              className={({ isActive }) =>
                cn(
                  "flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-full text-xs font-medium text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-5",
                  isActive && "bg-ink text-ink-foreground",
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
  );
}

/** Wordmark pill: sits over the rail, like the reference shell. */
function Logo() {
  const { persona } = useSession();
  return (
    <Link
      to={homePath(persona.role)}
      aria-label="Dispatchly home"
      className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full glass pr-1.5 pl-1.5 outline-none min-[420px]:pr-4 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {/* Provisional mark: a route line between two stops. */}
      <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="16" className="fill-ink" />
        <path d="M10 21.5c0-5.5 12-6.5 12-11" fill="none" className="stroke-ink-foreground" strokeWidth="2.25" strokeLinecap="round" />
        <circle cx="10" cy="21.5" r="2.5" className="fill-ink-foreground" />
        <circle cx="22" cy="10.5" r="2.5" className="fill-primary" />
      </svg>
      <span translate="no" className="hidden text-base font-medium tracking-tight min-[420px]:inline">
        Dispatchly
      </span>
    </Link>
  );
}

/**
 * Layout (one grid, every left edge on it):
 *   gutter 24px | rail 56px | gap 24px | content | gutter 24px
 * The right gutter equals the left one, so the content sits symmetrically in the
 * frame. The frame caps at 1728px (content max 1600px) and centres on wide screens,
 * so a 2560px monitor gets even margins instead of 2000px-wide tables.
 * Below md the rail moves into the menu sheet and the gutter drops to 12px.
 */
export function AppShell() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const { persona } = useSession();
  const isCrew = persona.role === "STAFF" || persona.role === "SUBCONTRACTOR";
  useShortcutsKey(useCallback(() => setShortcutsOpen(true), []));
  // First visit on a desktop: a short tour, once. Skipping counts as seen.
  useEffect(() => {
    if (!__USE_MOCKS__ || isCrew || !shouldAutoStartTour() || window.matchMedia("(max-width: 767px)").matches) return;
    const t = window.setTimeout(() => setTourOpen(true), 1200);
    return () => window.clearTimeout(t);
  }, [isCrew]);

  return (
    <div className="mx-auto min-h-svh w-full max-w-[1728px] pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] sm:pl-[max(1.5rem,env(safe-area-inset-left))]">
      <a
        href="#main"
        className="sr-only z-50 rounded-full bg-card px-4 py-2 text-sm shadow-pop focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <header className="flex h-[calc(4.5rem+env(safe-area-inset-top))] items-center gap-2 pt-[env(safe-area-inset-top)] sm:gap-3">
        <MobileNav />
        <Logo />
        <div className="hidden sm:block">
          <ScopeSwitcher />
        </div>
        <div className="ml-auto flex items-center gap-2 sm:gap-3">
          <LiveIndicator className="hidden xl:inline-flex" />
          <button
            type="button"
            data-tour="search"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => setPaletteOpen(true)}
            className="hidden h-11 w-56 items-center gap-2.5 xl:w-72 rounded-full glass pr-2 pl-4 text-sm text-muted-foreground outline-none hover:bg-(--glass-bg-strong) focus-visible:ring-3 focus-visible:ring-ring/50 lg:flex"
          >
            <Search className="size-4 shrink-0" aria-hidden />
            <span>Search or go to…</span>
            <Kbd className="ml-auto">{isMac ? "⌘ K" : "Ctrl K"}</Kbd>
          </button>
          <button
            type="button"
            aria-label="Search or go to a page"
            data-tour="search"
            onClick={() => setPaletteOpen(true)}
            className={iconButtonClass("lg", "glass text-foreground hover:bg-(--glass-bg-strong) lg:hidden")}
          >
            <Search aria-hidden />
          </button>
          <div data-tour="updates" className="flex empty:hidden">
            <Notifications />
          </div>
          <UserMenu />
        </div>
      </header>
      <div className="flex gap-6">
        <Rail onOpenPalette={() => setPaletteOpen(true)} onShortcuts={() => setShortcutsOpen(true)} onTour={() => setTourOpen(true)} />
        <main
          id="main"
          tabIndex={-1}
          className={cn("min-w-0 flex-1 pt-1 pb-10 outline-none", isCrew && "pb-[calc(7.5rem+env(safe-area-inset-bottom))] md:pb-10")}
        >
          <ScenarioBanner />
          <div data-page className={cn("flex w-full flex-col gap-6", isCrew && "max-w-2xl")}>
            <Outlet />
          </div>
        </main>
      </div>
      <CrewTabBar />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} onShortcuts={() => setShortcutsOpen(true)} onTour={() => setTourOpen(true)} />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <Tour open={tourOpen} onClose={() => setTourOpen(false)} />
    </div>
  );
}
