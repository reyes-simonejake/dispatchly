import { Button } from "@/components/ui/button";
import { PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle } from "@/components/ui/popover";
import { formatTime } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";

export interface Slot {
  assigneeId: string;
  cityId: string;
  startsAt: string;
  endsAt: string;
}

/**
 * Opens from an empty spot on the grid. A booking starts from an accepted quote, so this hands the chosen cleaner and time to
 * the booking form, where the quote, the address and the crew suggestions are picked.
 */
export function QuickCreateContent({ slot, lk, onDone, onBook }: { slot: Slot; lk: Lookups; onDone: () => void; onBook: (slot: Slot) => void }) {
  return (
    <PopoverContent className="w-80" align="start" side="bottom">
      <PopoverHeader>
        <PopoverTitle>Book a job here</PopoverTitle>
        <PopoverDescription className="nums">
          {lk.person(slot.assigneeId)}, {formatTime(slot.startsAt)} – {formatTime(slot.endsAt)}
        </PopoverDescription>
      </PopoverHeader>
      <p className="text-sm text-muted-foreground">Pick a quote the customer has accepted. This time and cleaner are filled in for you.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="button" size="sm" autoFocus onClick={() => onBook(slot)}>
          Choose a quote
        </Button>
      </div>
    </PopoverContent>
  );
}
