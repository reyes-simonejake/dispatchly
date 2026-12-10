import type { Customer } from "@dispatchly/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Merge, SearchX } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { crm } from "@/api/crm";
import { PersonAvatar } from "@/components/common/person-avatar";
import { matches } from "@/components/data-table/url-state";
import { EmptyState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

function Record({ customer, role }: { customer: Customer; role: string }) {
  return (
    <div className="surface-tile flex min-w-0 items-center gap-3 p-3">
      <PersonAvatar name={customer.name} size="md" />
      <div className="grid min-w-0 flex-1">
        <span className="text-xs text-muted-foreground">{role}</span>
        <span className="truncate text-sm font-medium" title={customer.name}>
          {customer.name}
        </span>
        <span className="truncate text-xs text-muted-foreground nums">{[customer.phone, customer.email].filter(Boolean).join(" · ")}</span>
      </div>
    </div>
  );
}

const MOVED = {
  leads: ["inquiry", "inquiries"],
  quotes: ["price quote", "price quotes"],
  bookings: ["booking", "bookings"],
  jobs: ["job", "jobs"],
  invoices: ["bill", "bills"],
  addresses: ["address", "addresses"],
  notes: ["note", "notes"],
} as const;

/** Two steps: pick the duplicate, then check which record stays. There is no undo, so it asks plainly. */
export function MergeDialog({
  current,
  customers,
  suggested,
  onClose,
  onMerged,
}: {
  current: Customer;
  customers: Customer[];
  /** Ids that share a phone or email with the current record: listed first. */
  suggested: string[];
  onClose: () => void;
  onMerged: (survivorId: string) => void;
}) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const [otherId, setOtherId] = useState<string | null>(suggested[0] ?? null);
  // Until someone swaps, keep whichever record has more jobs, then the older one.
  const [keep, setKeep] = useState<boolean | null>(null);
  const [sure, setSure] = useState(false);
  const other = customers.find((c) => c.id === otherId);
  const keepCurrent = keep ?? (!other || current.jobsCount > other.jobsCount || (current.jobsCount === other.jobsCount && current.createdAt <= other.createdAt));
  const choices = customers
    .filter((c) => c.id !== current.id && matches(q, c.name, c.phone, c.email))
    .sort((a, b) => Number(suggested.includes(b.id)) - Number(suggested.includes(a.id)) || a.name.localeCompare(b.name))
    .slice(0, 30);
  const survivor = keepCurrent ? current : other;
  const duplicate = keepCurrent ? other : current;

  const merge = useMutation({
    mutationFn: () => crm.customers.merge({ survivorId: survivor!.id, duplicateId: duplicate!.id }),
    onSuccess: async ({ survivorId, moved }) => {
      const parts = Object.entries(moved)
        .filter(([, n]) => n > 0)
        .map(([kind, n]) => `${n} ${MOVED[kind as keyof typeof MOVED][n === 1 ? 0 : 1]}`);
      toast.success("Records merged", { description: parts.length ? `Moved ${parts.join(", ")}.` : "There was nothing to move." });
      await queryClient.invalidateQueries({ queryKey: [persona.id, "customers"] });
      void queryClient.invalidateQueries({ queryKey: [persona.id, "leads"] });
      onMerged(survivorId);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Merge a duplicate</DialogTitle>
          <DialogDescription>Their inquiries, jobs, invoices and notes move to the record you keep. The other record is retired.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Input aria-label="Find the duplicate record" placeholder="Search by name, phone or email…" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
          {choices.length === 0 ? (
            <EmptyState size="compact" icon={SearchX} title="No one matches" description="Try part of their name or phone number." />
          ) : (
            <ul className="max-h-44 overflow-y-auto" aria-label="Possible duplicate records">
              {choices.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    aria-pressed={c.id === otherId}
                    onClick={() => {
                      setOtherId(c.id);
                      setKeep(null);
                      setSure(false);
                    }}
                    className={cn(
                      "flex w-full min-w-0 items-center gap-3 rounded-xl p-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                      c.id === otherId && "bg-ink text-ink-foreground hover:bg-ink",
                    )}
                  >
                    <PersonAvatar name={c.name} size="sm" />
                    <span className="grid min-w-0 flex-1">
                      <span className="truncate text-sm">{c.name}</span>
                      <span className={cn("truncate text-xs nums", c.id === otherId ? "opacity-80" : "text-muted-foreground")}>{c.phone}</span>
                    </span>
                    {suggested.includes(c.id) ? <span className="dot-accent size-2 shrink-0 rounded-full" role="img" aria-label="Same phone or email" /> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {other && survivor && duplicate ? (
            <div className="grid gap-2">
              <Record customer={survivor} role="Keep this one" />
              <Record customer={duplicate} role="Merge into it and retire" />
              <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setKeep(!keepCurrent)}>
                <ArrowLeftRight aria-hidden />
                Swap which one stays
              </Button>
              <label className="flex items-start gap-2.5 text-sm">
                <Checkbox checked={sure} onCheckedChange={(v) => setSure(v === true)} className="mt-0.5" />
                <span>These are the same customer. I understand this can’t be undone.</span>
              </label>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!other || !sure || merge.isPending} onClick={() => merge.mutate()}>
            <Merge aria-hidden />
            {merge.isPending ? "Merging…" : "Merge records"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
