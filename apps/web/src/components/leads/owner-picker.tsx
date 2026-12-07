import { Check, ChevronDown, UserRoundX } from "lucide-react";
import { type ReactNode, useState } from "react";
import { PersonAvatar } from "@/components/common/person-avatar";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Lookups } from "@/lib/lookups";
import { cn } from "@/lib/utils";

/**
 * Searchable "who looks after this" list. Type to filter, arrows to move, Enter to
 * pick. Used inline in the table and from the detail pane.
 */
export function OwnerPicker({
  value,
  lk,
  onChange,
  people,
  label,
  trigger,
  align = "start",
}: {
  value: string | null;
  lk: Lookups;
  onChange: (id: string | null) => void;
  people?: Array<{ id: string; name: string }>;
  label: string;
  trigger?: ReactNode;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const list = people ?? lk.people;
  const pick = (id: string | null) => {
    setOpen(false);
    if (id !== value) onChange(id);
  };
  const name = lk.person(value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            aria-label={`${label}: ${name ?? "no one yet"}. Change`}
            onClick={(e) => e.stopPropagation()}
            className="group/owner -mx-1.5 flex h-9 max-w-full min-w-0 items-center gap-2.5 rounded-lg px-1.5 text-left text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:bg-muted"
          >
            {name ? <PersonAvatar name={name} size="sm" /> : <span aria-hidden className="size-7 shrink-0 rounded-full border border-dashed border-muted-foreground/60" />}
            <span className={cn("min-w-0 truncate", !name && "text-muted-foreground")}>{name ?? "No one yet"}</span>
            <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/owner:opacity-100 group-focus-visible/owner:opacity-100 group-data-[state=open]/owner:opacity-100" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align={align} onClick={(e) => e.stopPropagation()}>
        <Command>
          <CommandInput placeholder="Find a team member…" />
          <CommandList>
            <CommandEmpty>Nobody by that name.</CommandEmpty>
            <CommandGroup heading={label}>
              {list.map((p) => (
                <CommandItem key={p.id} value={p.name} onSelect={() => pick(p.id)}>
                  <PersonAvatar name={p.name} size="xs" />
                  <span className="flex-1 truncate">{p.name}</span>
                  {p.id === value ? <Check aria-hidden className="size-4" /> : null}
                </CommandItem>
              ))}
            </CommandGroup>
            {value ? (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem value="no one take off" onSelect={() => pick(null)}>
                    <UserRoundX aria-hidden />
                    Take it off them
                  </CommandItem>
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
