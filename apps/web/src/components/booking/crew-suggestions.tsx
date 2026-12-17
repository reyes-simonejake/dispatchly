import { useQuery } from "@tanstack/react-query";
import { Sparkles, Users } from "lucide-react";
import { queries } from "@/api/queries";
import { Truncate } from "@/components/data-table/cells";
import { EmptyState, ErrorState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { useLookups } from "@/lib/lookups";
import { insideWindows } from "@/lib/quote-rules";
import { conflictKindLabel } from "@/lib/schedule-conflict";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

interface Props {
  cityId: string;
  serviceId: string;
  startsAt: string;
  endsAt: string;
  selected: string[];
  onChange: (userIds: string[]) => void;
}

/**
 * Who should take this slot, best first, each with the reason in plain words (the API writes the sentence: free, distance, rating,
 * how busy the day is). Pick one or more; the first picked leads the job. The manager decides, the list only suggests.
 */
export function CrewSuggestions({ cityId, serviceId, startsAt, endsAt, selected, onChange }: Props) {
  const { persona } = useSession();
  const query = useQuery(queries.crewSuggestions(persona.id, { cityId, serviceId, startsAt, endsAt }));
  const lk = useLookups();
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  if (query.isPending) {
    return (
      <div role="status" className="grid gap-2">
        <span className="sr-only">Finding who is free…</span>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-20 rounded-xl" style={{ opacity: 1 - i * 0.2 }} />
        ))}
      </div>
    );
  }
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} what="the suggestions" />;
  const list = query.data;
  if (list.length === 0) {
    return <EmptyState icon={Users} size="compact" title="Nobody offers this cleaning here yet" description="Add the service to a cleaner’s profile in Team, or pick another type of cleaning." />;
  }
  const best = list.find((s) => s.isFree);
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{list.filter((s) => s.isFree).length} of {list.length} free at that time</p>
        {best ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => onChange([best.userId])} className="pointer-coarse:h-11">
            <Sparkles aria-hidden />
            Pick the best match
          </Button>
        ) : null}
      </div>
      <ul className="grid gap-2" aria-label="Suggested crew">
        {list.map((s) => {
          const on = selected.includes(s.userId);
          const lead = selected[0] === s.userId;
          return (
            <li key={s.userId}>
              <label className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3 transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50", on ? "border-foreground bg-accent-soft" : "bg-card hover:bg-muted")}>
                <Checkbox checked={on} onCheckedChange={() => toggle(s.userId)} className="mt-0.5" aria-label={`${s.name}${s.isFree ? ", free" : ", not free"}`} />
                <span className="grid min-w-0 flex-1 gap-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <Truncate className="max-w-full text-sm font-medium">{s.name}</Truncate>
                    <span className={cn("inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium", s.isFree ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground ring-1 ring-border")}>
                      {s.isFree ? "Free" : s.conflicts.map(conflictKindLabel).join(", ") || "Not free"}
                    </span>
                    {insideWindows(lk.people.find((p) => p.id === s.userId)?.workingWindows, Date.parse(startsAt), Date.parse(endsAt)) === false ? (
                      <span className="text-[11px] text-muted-foreground" data-testid="outside-hours">Outside their usual hours</span>
                    ) : null}
                    {s.kind === "SUBCONTRACTOR" ? <span className="text-[11px] text-muted-foreground">Partner team</span> : null}
                    {lead ? <span className="text-[11px] font-medium">Leads the job</span> : null}
                  </span>
                  <span className="text-xs/relaxed text-pretty text-muted-foreground" data-testid="suggestion-why">
                    {s.explanation}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
