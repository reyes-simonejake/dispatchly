import { Check, ChevronDown } from "lucide-react";
import type { LeadStatus } from "@dispatchly/shared";
import { LEAD_STATUS, Status } from "@/components/status";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** The order an inquiry usually moves through. */
export const LEAD_FLOW: LeadStatus[] = ["NEW", "ASSIGNED", "CONTACTED", "QUOTED", "BOOKED", "LOST"];

/** The status chip is also the control to change it: click (or Enter) for the list. */
export function LeadStatusPicker({ status, name, onChange }: { status: LeadStatus; name: string; onChange: (s: LeadStatus) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Status for ${name}: ${LEAD_STATUS[status].label}. Change`}
        onClick={(e) => e.stopPropagation()}
        className="group/status -mx-1 inline-flex max-w-full items-center gap-1 rounded-full p-0.5 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:bg-muted"
      >
        <Status {...LEAD_STATUS[status]} />
        <ChevronDown aria-hidden className="mr-1 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/status:opacity-100 group-focus-visible/status:opacity-100 group-data-[state=open]/status:opacity-100" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Change status</DropdownMenuLabel>
        {LEAD_FLOW.map((s) => {
          const Icon = LEAD_STATUS[s].icon;
          return (
            <DropdownMenuItem key={s} disabled={s === status} onSelect={() => onChange(s)}>
              {Icon ? <Icon aria-hidden /> : null}
              <span className="flex-1">{LEAD_STATUS[s].label}</span>
              {s === status ? <Check aria-hidden /> : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
