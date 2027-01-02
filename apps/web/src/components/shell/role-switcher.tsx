import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FlaskConical, Footprints, LogOut, Monitor, Moon, RotateCcw, Sun } from "lucide-react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { api } from "@/api";
import { PersonAvatar } from "@/components/common/person-avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { homePath } from "@/lib/nav";
import { useSession } from "@/lib/session";
import { useMediaQuery } from "@/lib/use-media-query";
import { isTheme, useTheme } from "@/lib/theme";
import { isScenario, SCENARIOS } from "./options";

const THEME_ICON = { light: Sun, dark: Moon, system: Monitor } as const;

/**
 * Top-bar account pill: who you are acting as, plus the demo controls (view as
 * another role, mock scenario, reset) and the theme.
 */
export function UserMenu() {
  const { persona, personas, setPersonaId, scenario, setScenario, signOut } = useSession();
  const { theme, setTheme } = useTheme();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // A submenu has nowhere to open on a phone (it lands off screen), so its choices sit in the menu itself.
  const narrow = useMediaQuery("(max-width: 639px)");

  const reset = useMutation({
    mutationFn: api.demo.reset,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      toast.success("Practice data is back to the start");
    },
    onError: (error) => toast.error(error.message),
  });

  function switchTo(id: string) {
    const next = personas.find((p) => p.id === id);
    if (!next || next.id === persona.id) return;
    setPersonaId(next.id);
    navigate(homePath(next.role));
    toast(`You’re now seeing the app as ${next.name}`, { description: next.title });
  }

  const themeChoices = (
    <DropdownMenuRadioGroup value={theme} onValueChange={(v) => isTheme(v) && setTheme(v)}>
      <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="system">Same as my device</DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  );
  const scenarioChoices = (
    <DropdownMenuRadioGroup value={scenario} onValueChange={(v) => isScenario(v) && setScenario(v)}>
      {SCENARIOS.map((s) => (
        <DropdownMenuRadioItem key={s.value} value={s.value}>
          <span className="grid leading-tight">
            <span>{s.label}</span>
            <span className="text-xs text-muted-foreground">{s.hint}</span>
          </span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
  const ThemeIcon = THEME_ICON[theme];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Signed in as ${persona.name} ${persona.title}. Open your menu`}
        className="inline-flex h-11 items-center gap-2.5 rounded-full glass py-1.5 pr-1.5 pl-1.5 text-left sm:pr-3 outline-none hover:bg-(--glass-bg-strong) focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:bg-muted"
      >
        <PersonAvatar name={persona.name} size="md" />
        <span className="hidden min-w-0 leading-tight lg:grid">
          <span className="truncate text-sm font-medium">{persona.name}</span>{" "}
          <span className="truncate text-xs text-muted-foreground">{persona.title}</span>
        </span>
        {scenario !== "live" ? <FlaskConical className="size-4 text-accent-strong" aria-label="Practice view is on" /> : null}
        <ChevronDown className="hidden size-4 text-muted-foreground sm:block" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="w-72">
        <DropdownMenuLabel className="flex items-center gap-3 py-2">
          <PersonAvatar name={persona.name} size="lg" />
          <span className="grid min-w-0 leading-tight">
            <span className="truncate text-sm font-medium">{persona.name}</span>
            <span className="truncate text-xs font-normal text-muted-foreground">{persona.title}</span>
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {__USE_MOCKS__ ? (
          <>
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">See the app as</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={persona.id} onValueChange={switchTo}>
          {personas.map((p) => (
            <DropdownMenuRadioItem key={p.id} value={p.id} className="py-1.5">
              <span className="grid leading-tight">
                <span className="text-sm">{p.name}</span>
                <span className="text-xs text-muted-foreground">{p.title}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
          </>
        ) : null}
        {narrow ? (
          <>
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Look</DropdownMenuLabel>
            {themeChoices}
          </>
        ) : (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <ThemeIcon aria-hidden />
              Look
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>{themeChoices}</DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {__USE_MOCKS__ ? (
          <>
        {narrow ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Practice view</DropdownMenuLabel>
            {scenarioChoices}
          </>
        ) : (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <FlaskConical aria-hidden />
              Practice view: {SCENARIOS.find((s) => s.value === scenario)?.label}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-56">{scenarioChoices}</DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        <DropdownMenuItem onSelect={() => navigate("/start")}>
          <Footprints aria-hidden />
          Back to the demo’s first page
        </DropdownMenuItem>
        <DropdownMenuItem disabled={reset.isPending} onSelect={() => reset.mutate()}>
          <RotateCcw aria-hidden />
          Start practice data over
        </DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={signOut}>
              <LogOut aria-hidden />
              Sign out
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
