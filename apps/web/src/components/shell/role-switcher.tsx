import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronsUpDown, FlaskConical, RotateCcw } from "lucide-react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { api } from "@/api";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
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
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { initials } from "@/lib/format";
import { homePath, ROLE_LABEL } from "@/lib/nav";
import { useSession } from "@/lib/session";
import { isScenario, SCENARIOS } from "./options";

/** Sidebar footer: who you are acting as, plus demo-only controls. */
export function RoleSwitcher() {
  const { persona, personas, setPersonaId, scenario, setScenario } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const reset = useMutation({
    mutationFn: api.demo.reset,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      toast.success("Demo data reset");
    },
    onError: (error) => toast.error(error.message),
  });

  function switchTo(id: string) {
    const next = personas.find((p) => p.id === id);
    if (!next || next.id === persona.id) return;
    setPersonaId(next.id);
    navigate(homePath(next.role));
    toast(`Now viewing as ${next.name}`, { description: next.title });
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="rounded-full data-[state=open]:bg-sidebar-accent" aria-label={`Acting as ${persona.name}, ${ROLE_LABEL[persona.role]}. Switch role`}>
              <Avatar className="size-8">
                <AvatarFallback className="bg-ink text-xs font-medium text-ink-foreground">{initials(persona.name)}</AvatarFallback>
              </Avatar>
              <span className="grid flex-1 text-left leading-tight">
                <span className="truncate text-sm font-medium">{persona.name}</span>
                <span className="truncate text-xs text-muted-foreground">{persona.title}</span>
              </span>
              {scenario !== "live" ? <FlaskConical className="size-4 text-accent-strong" aria-label="Mock scenario active" /> : null}
              <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" aria-hidden />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-64">
            <DropdownMenuLabel className="text-xs text-muted-foreground">View the app as</DropdownMenuLabel>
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
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <FlaskConical aria-hidden />
                Mock scenario: {SCENARIOS.find((s) => s.value === scenario)?.label}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-56">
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
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem disabled={reset.isPending} onSelect={() => reset.mutate()}>
              <RotateCcw aria-hidden />
              Reset demo data
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
