import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Lock, MapPin } from "lucide-react";
import { queries } from "@/api/queries";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSession } from "@/lib/session";

const ALL = "all";
const pill =
  "inline-flex h-11 items-center gap-2 rounded-full glass pr-4 pl-1.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * Which city the screens show. Admins choose (persisted); managers are fixed to
 * their city, which the API enforces anyway, so their pill is read-only.
 */
export function ScopeSwitcher() {
  const { persona, cityScope, setCityScope } = useSession();
  const reference = useQuery(queries.reference(persona.id));
  const cities = reference.data?.cities ?? [];
  const current = cityScope === null ? "All cities" : (cities.find((c) => c.id === cityScope)?.name ?? "Your city");
  const pin = (
    <span className="grid size-8 place-items-center rounded-full bg-secondary [&_svg]:block [&_svg]:size-4">
      <MapPin aria-hidden />
    </span>
  );

  if (persona.role === "STAFF" || persona.role === "SUBCONTRACTOR") return null;

  if (persona.cityId !== null) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} className={pill} aria-label={`City: ${current}. You can only see this city.`}>
            {pin}
            {current}
            <Lock className="size-3.5 text-muted-foreground" aria-hidden />
          </span>
        </TooltipTrigger>
        <TooltipContent>Your role covers {current} only</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={pill} aria-label={`City: ${current}. Change city`}>
        {pin}
        <span className="max-w-32 truncate">{current}</span>
        <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Show numbers for</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={cityScope ?? ALL} onValueChange={(v) => setCityScope(v === ALL ? null : v)}>
          <DropdownMenuRadioItem value={ALL}>All cities</DropdownMenuRadioItem>
          {cities.map((c) => (
            <DropdownMenuRadioItem key={c.id} value={c.id}>
              {c.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

