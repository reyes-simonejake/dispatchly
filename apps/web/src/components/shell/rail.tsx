import { CircleHelp, Compass, Keyboard, Moon, Search, Sun } from "lucide-react";
import { NavLink, useLocation } from "react-router";
import { iconButtonClass } from "@/components/common/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { labelFor, type NavItem, navFor } from "@/lib/nav";
import { useSession } from "@/lib/session";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/* On a short window the islands pack tighter, so the screens never run into the utilities. */
const SHORT_ISLAND = "[@media(max-height:820px)]:p-1.5";
const SHORT_LIST = "[@media(max-height:820px)]:gap-0.5";
const SHORT_BUTTON = "[@media(max-height:820px)]:size-9";

/** A white pill island holding a vertical group of 40px round buttons, 8px apart. */
function RailGroup({ label, children, className, tour }: { label: string; children: React.ReactNode; className?: string; tour?: string }) {
  return (
    <nav aria-label={label} data-tour={tour} className={cn("rounded-full glass p-2", SHORT_ISLAND, className)}>
      <ul className={cn("flex flex-col items-center gap-2", SHORT_LIST)}>{children}</ul>
    </nav>
  );
}

function RailLink({ item }: { item: NavItem }) {
  const { persona } = useSession();
  const { pathname } = useLocation();
  const label = labelFor(item, persona.role);
  // A manager reaches their own pay from the Pay screens, so that item stays lit there.
  const active = pathname === item.path || pathname.startsWith(`${item.path}/`) || (item.id === "pay" && pathname === "/my-pay");
  return (
    <li>
      <Tooltip>
        <TooltipTrigger asChild>
          <NavLink
            to={item.path}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            className={iconButtonClass(
              "md",
              cn(SHORT_BUTTON, active ? "bg-ink text-ink-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"),
            )}
          >
            <item.icon aria-hidden />
          </NavLink>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={12}>
          {label}
        </TooltipContent>
      </Tooltip>
    </li>
  );
}

/** Light/dark as a two-button segment, like the reference rail's top pill. */
function ThemeGroup() {
  const { resolvedTheme: resolved, setTheme } = useTheme();
  const options = [
    { value: "light", label: "Light theme", icon: Sun },
    { value: "dark", label: "Dark theme", icon: Moon },
  ] as const;
  return (
    <div role="group" aria-label="Theme" className={cn("rounded-full glass p-2", SHORT_ISLAND)}>
      <ul className={cn("flex flex-col items-center gap-2", SHORT_LIST)}>
        {options.map(({ value, label, icon: Icon }) => {
          const on = resolved === value;
          return (
            <li key={value}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={label}
                    aria-pressed={on}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setTheme(value, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
                    }}
                    className={iconButtonClass(
                      "md",
                      cn(SHORT_BUTTON, on ? "bg-background text-foreground ring-1 ring-border ring-inset" : "text-muted-foreground hover:bg-secondary hover:text-foreground"),
                    )}
                  >
                    <Icon aria-hidden />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={12}>
                  {label}
                </TooltipContent>
              </Tooltip>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Desktop rail (md and up): contained pill islands on the canvas. Theme on top,
 * the screens in the middle, utilities anchored at the bottom. Below md the same
 * items live in the menu sheet (MobileNav).
 */
export function Rail({ onOpenPalette, onShortcuts, onTour }: { onOpenPalette: () => void; onShortcuts: () => void; onTour: () => void }) {
  const { persona } = useSession();
  const items = navFor(persona.role);
  const main = items.filter((i) => i.group !== "utility");
  const utility = items.filter((i) => i.group === "utility");
  return (
    <aside className="sticky top-6 hidden h-[calc(100svh-7.5rem)] min-h-[30rem] w-14 shrink-0 flex-col items-center justify-between md:flex">
      <div className="flex flex-col items-center gap-3 [@media(max-height:820px)]:gap-2">
        <ThemeGroup />
        <RailGroup label="Main" tour="nav">
          {main.map((item) => (
            <RailLink key={item.id} item={item} />
          ))}
        </RailGroup>
      </div>
      <RailGroup label="Utilities">
        {utility.map((item) => (
          <RailLink key={item.id} item={item} />
        ))}
        <li>
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger
                  aria-label="Help"
                  data-tour="help"
                  className={iconButtonClass("md", cn(SHORT_BUTTON, "text-muted-foreground hover:bg-secondary hover:text-foreground data-[state=open]:bg-secondary"))}
                >
                  <CircleHelp aria-hidden />
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={12}>
                Help
              </TooltipContent>
            </Tooltip>
            <DropdownMenuContent side="right" align="end" sideOffset={12} className="w-60">
              <DropdownMenuItem onSelect={onOpenPalette}>
                <Search aria-hidden />
                Search or do something
                <DropdownMenuShortcut>⌘K</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onShortcuts}>
                <Keyboard aria-hidden />
                Keyboard shortcuts
                <DropdownMenuShortcut>?</DropdownMenuShortcut>
              </DropdownMenuItem>
              {__USE_MOCKS__ ? (
              <DropdownMenuItem onSelect={onTour}>
                <Compass aria-hidden />
                Show me around
              </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </li>
      </RailGroup>
    </aside>
  );
}
