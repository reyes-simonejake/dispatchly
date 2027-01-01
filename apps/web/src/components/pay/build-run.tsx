import { payPeriodFor } from "@dispatchly/shared";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLookups } from "@/lib/lookups";
import { addDays, approveFrom, localDay, periodHasEnded, periodLabel, recentPeriods, shortDay } from "@/lib/pay-words";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { usePayMutations } from "./use-pay-mutations";

/** One tick per day of the half month, filled up to today: how much of it has happened. */
function DayRuler({ start, end }: { start: string; end: string }) {
  const today = localDay();
  const days: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  return (
    <div aria-hidden className="grid gap-1.5">
      <div className="flex gap-0.5 sm:gap-1">
        {days.map((d) => (
          <span key={d} className={cn("h-7 flex-1 rounded-full", d < today ? "bg-ink" : d === today ? "bg-primary" : "bg-muted")} />
        ))}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground nums">
        <span>{shortDay(start)}</span>
        <span>{shortDay(end)}</span>
      </div>
    </div>
  );
}

/** Pick a city and a half month, and work out what is owed. Safe to press again: it recalculates the same draft. */
export function BuildRun() {
  const { persona, cityScope } = useSession();
  const lk = useLookups();
  const navigate = useNavigate();
  const { build } = usePayMutations();
  const periods = recentPeriods(6);
  // The last half month that has ended is the one there is something to do with.
  const [start, setStart] = useState(periods[1]!.periodStart);
  const [picked, setPicked] = useState<string | null>(null);
  const cityId = persona.cityId ?? picked ?? cityScope ?? lk.cities[0]?.id ?? "";
  const period = payPeriodFor(start);
  const ended = periodHasEnded(period.periodEnd);
  const draftId = build.error instanceof ApiError && build.error.code === "pay_run_draft_exists" ? String(build.error.extra.payRunId ?? "") : "";

  return (
    <section aria-labelledby="build-title" className="surface-card grid gap-5 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-center lg:gap-10">
      <div className="grid gap-3">
        <div>
          <h2 id="build-title" className="text-base font-medium">
            Work out a pay run
          </h2>
          <p className="mt-1 text-sm text-muted-foreground text-pretty">Commission and partner payouts, added up from finished jobs. Nothing is paid until you approve it.</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {persona.cityId === null && lk.cities.length > 1 ? (
            <Field className="w-auto min-w-40 flex-1">
              <FieldLabel htmlFor="build-city">City</FieldLabel>
              <Select value={cityId} onValueChange={(v) => (setPicked(v), build.reset())}>
                <SelectTrigger id="build-city" className="w-full">
                  <SelectValue placeholder="Choose a city" />
                </SelectTrigger>
                <SelectContent>
                  {lk.cities.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <Field className="w-auto min-w-52 flex-1">
            <FieldLabel htmlFor="build-period">Period</FieldLabel>
            <Select value={start} onValueChange={(v) => (setStart(v), build.reset())}>
              <SelectTrigger id="build-period" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {periods.map((p) => (
                  <SelectItem key={p.periodStart} value={p.periodStart}>
                    {periodLabel(p.periodStart, p.periodEnd)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      </div>
      <div className="grid gap-4">
        <DayRuler start={period.periodStart} end={period.periodEnd} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-48 text-sm">{ended ? "This period has ended, so it can be approved now." : `Still running. You can look now and approve from ${approveFrom(period.periodEnd)}.`}</p>
          <Button
            disabled={!cityId || build.isPending}
            onClick={() => build.mutate({ cityId, periodStart: start }, { onSuccess: (run) => void navigate(`/pay/runs/${run.id}`) })}
          >
            {build.isPending ? "Adding up…" : "Work it out"}
          </Button>
        </div>
        {build.isError ? (
          <p role="alert" className="rounded-xl bg-muted p-3 text-sm font-medium">
            {build.error.message}{" "}
            {draftId ? (
              <Link to={`/pay/runs/${draftId}`} className="underline underline-offset-4">
                Open that draft
              </Link>
            ) : null}
          </p>
        ) : null}
      </div>
    </section>
  );
}
