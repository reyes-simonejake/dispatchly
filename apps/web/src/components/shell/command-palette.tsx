import { useQuery } from "@tanstack/react-query";
import { BookUser, CalendarPlus, Compass, FlaskConical, Inbox, Keyboard, Plus, SearchX, UserRound, UserRoundPlus } from "lucide-react";
import { queries } from "@/api/queries";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { EmptyState } from "@/components/states/states";
import { homePath, labelFor, navFor, ROLE_LABEL } from "@/lib/nav";
import { useScope, useSession } from "@/lib/session";
import { useTheme } from "@/lib/theme";
import { SCENARIOS, THEMES } from "./options";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onShortcuts: () => void;
  onTour: () => void;
}

/** ⌘K / Ctrl+K. Lists only what the current role can reach. */
export function CommandPalette({ open, onOpenChange, onShortcuts, onTour }: CommandPaletteProps) {
  const { persona, personas, setPersonaId, setScenario } = useSession();
  const scope = useScope();
  const isManager = persona.role === "ADMIN" || persona.role === "CITY_MANAGER";
  // Only fetched while the palette is open; usually already cached by the lists.
  const customers = useQuery({ ...queries.customers(scope), enabled: open && isManager });
  const leads = useQuery({ ...queries.leads(scope), enabled: open && isManager });
  const people = customers.data?.items ?? [];
  const inquiries = leads.data?.items ?? [];
  const waiting = inquiries.filter((l) => l.status === "NEW" && l.assigneeId === null).slice(0, 6);
  const { setTheme } = useTheme();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        onOpenChange(!open);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) setTyped("");
  }, [open]);

  const run = (action: () => void) => () => {
    onOpenChange(false);
    action();
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Go to a page, see the app as someone else, or change the look.">
      <Command>
        <CommandInput value={typed} onValueChange={setTyped} placeholder="Type a page, a customer, “add” or “dark”…" />
        <CommandList>
          <CommandEmpty className="py-0">
            <EmptyState
              size="compact"
              icon={SearchX}
              title={typed.trim() ? `Nothing matches “${typed.trim().slice(0, 40)}”` : "Nothing to show"}
              description="Try a page name like “jobs”, a customer’s name, or a word like “add” or “dark”."
              className="min-w-0 [&_[data-slot=empty-title]]:break-words"
            />
          </CommandEmpty>
          {isManager ? (
            <>
              <CommandGroup heading="Do something">
                {__USE_MOCKS__ ? (
                  <>
                    <CommandItem value="do add an inquiry new lead" onSelect={run(() => navigate("/leads?new=1"))}>
                      <Plus aria-hidden />
                      Add an inquiry
                    </CommandItem>
                    <CommandItem value="do book a job new" onSelect={run(() => navigate("/jobs?new=1"))}>
                      <CalendarPlus aria-hidden />
                      Book a job
                    </CommandItem>
                  </>
                ) : null}
                {waiting.map((l) => (
                  <CommandItem key={l.id} value={`do assign give ${l.customerName}`} onSelect={run(() => navigate(`/leads?open=${l.id}`))}>
                    <UserRoundPlus aria-hidden />
                    <span>Assign {l.customerName}</span>
                    <span className="ml-2 truncate text-xs text-muted-foreground">Nobody is looking after them yet</span>
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandSeparator />
            </>
          ) : null}
          <CommandGroup heading="Go to">
            {navFor(persona.role).map((item) => (
              <CommandItem key={item.id} value={`go ${labelFor(item, persona.role)}`} onSelect={run(() => navigate(item.path))}>
                <item.icon aria-hidden />
                <span>{labelFor(item, persona.role)}</span>
                <span className="ml-2 truncate text-xs text-muted-foreground">{item.description}</span>
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          {isManager && people.length ? (
            <>
              <CommandGroup heading="Customers">
                {people.map((c) => (
                  <CommandItem key={c.id} value={`customer find ${c.name} ${c.phone}`} onSelect={run(() => navigate(`/customers?open=${c.id}`))}>
                    <BookUser aria-hidden />
                    <span>{c.name}</span>
                    <span className="ml-2 truncate text-xs text-muted-foreground nums">{c.phone}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandSeparator />
            </>
          ) : null}
          {isManager && inquiries.length ? (
            <>
              <CommandGroup heading="Inquiries">
                {inquiries.slice(0, 40).map((l) => (
                  <CommandItem key={l.id} value={`inquiry ${l.customerName} ${l.phone}`} onSelect={run(() => navigate(`/leads?open=${l.id}`))}>
                    <Inbox aria-hidden />
                    {l.customerName}
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandSeparator />
            </>
          ) : null}
          {__USE_MOCKS__ ? (
          <>
          <CommandGroup heading="See the app as">
            {personas
              .filter((p) => p.id !== persona.id)
              .map((p) => (
                <CommandItem
                  key={p.id}
                  value={`role ${p.name} ${ROLE_LABEL[p.role]} ${p.title}`}
                  onSelect={run(() => {
                    setPersonaId(p.id);
                    navigate(homePath(p.role));
                  })}
                >
                  <UserRound aria-hidden />
                  <span>{p.name}</span>
                  <CommandShortcut>{ROLE_LABEL[p.role]}</CommandShortcut>
                </CommandItem>
              ))}
          </CommandGroup>
          <CommandSeparator />
          </>
          ) : null}
          <CommandGroup heading="Look">
            {THEMES.map(({ value, label, icon: Icon }) => (
              <CommandItem key={value} value={`theme switch to ${label} mode`} onSelect={run(() => setTheme(value))}>
                <Icon aria-hidden />
                {value === "system" ? "Match my device’s look" : `Switch to ${label.toLowerCase()} mode`}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Help">
            <CommandItem value="help keyboard shortcuts" onSelect={run(onShortcuts)}>
              <Keyboard aria-hidden />
              Keyboard shortcuts
              <CommandShortcut>?</CommandShortcut>
            </CommandItem>
            {__USE_MOCKS__ ? (
              <CommandItem value="help tour show me around" onSelect={run(onTour)}>
                <Compass aria-hidden />
                Show me around
              </CommandItem>
            ) : null}
          </CommandGroup>
          {__USE_MOCKS__ ? (
          <>
          <CommandSeparator />
          <CommandGroup heading="Practice views">
            {SCENARIOS.map((s) => (
              <CommandItem key={s.value} value={`scenario ${s.label}`} onSelect={run(() => setScenario(s.value))}>
                <FlaskConical aria-hidden />
                {s.label}
                <span className="ml-2 text-xs text-muted-foreground">{s.hint}</span>
              </CommandItem>
            ))}
          </CommandGroup>
          </>
          ) : null}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
