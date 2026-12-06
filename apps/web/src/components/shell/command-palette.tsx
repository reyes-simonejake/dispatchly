import { FlaskConical, UserRound } from "lucide-react";
import { useEffect } from "react";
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
import { homePath, labelFor, navFor, ROLE_LABEL } from "@/lib/nav";
import { useSession } from "@/lib/session";
import { useTheme } from "@/lib/theme";
import { SCENARIOS, THEMES } from "./options";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** ⌘K / Ctrl+K. Lists only what the current role can reach. */
export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const { persona, personas, setPersonaId, setScenario } = useSession();
  const { setTheme } = useTheme();
  const navigate = useNavigate();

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

  const run = (action: () => void) => () => {
    onOpenChange(false);
    action();
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Command palette" description="Go to a screen, switch role or change theme.">
      <Command>
        <CommandInput placeholder="Go to, switch role, change theme…" />
        <CommandList>
          <CommandEmpty>No matching command.</CommandEmpty>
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
          <CommandGroup heading="View as">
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
          <CommandGroup heading="Theme">
            {THEMES.map(({ value, label, icon: Icon }) => (
              <CommandItem key={value} value={`theme ${label}`} onSelect={run(() => setTheme(value))}>
                <Icon aria-hidden />
                {label} theme
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Mock scenario">
            {SCENARIOS.map((s) => (
              <CommandItem key={s.value} value={`scenario ${s.label}`} onSelect={run(() => setScenario(s.value))}>
                <FlaskConical aria-hidden />
                {s.label}
                <span className="ml-2 text-xs text-muted-foreground">{s.hint}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
