import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { queries } from "@/api/queries";
import type { Job } from "@/api/types";
import { PersonName, ServiceName } from "@/components/ref-names";
import { EmptyState, QueryView } from "@/components/states/states";
import { JobStatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { dayRange, formatTime, formatWeekday } from "@/lib/format";
import { useSession } from "@/lib/session";
import { RouteGate, ScreenHeader } from "./route-gate";

function groupByAssignee(jobs: Job[]): Array<[string, Job[]]> {
  const groups = new Map<string, Job[]>();
  for (const job of jobs) groups.set(job.assigneeId, [...(groups.get(job.assigneeId) ?? []), job]);
  return [...groups.entries()];
}

/** Provisional: a per-crew day list. The drag-and-drop resource calendar is Phase 3. */
function CalendarScreen() {
  const { persona } = useSession();
  const [today] = useState(() => new Date());
  // The day offset lives in the URL (?day=1) so a shared link opens the same day.
  const [params, setParams] = useSearchParams();
  const offset = Number.parseInt(params.get("day") ?? "0", 10) || 0;
  const setOffset = (next: number | ((o: number) => number)) => {
    const value = typeof next === "function" ? next(offset) : next;
    setParams(value === 0 ? {} : { day: String(value) }, { replace: true });
  };
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
  const query = useQuery(queries.jobs(persona.id, dayRange(day)));

  return (
    <>
      <ScreenHeader
        routeId="calendar"
        actions={
          <div className="flex items-center gap-1" role="group" aria-label="Choose day">
            <Button variant="outline" size="icon" className="size-10 rounded-full" aria-label="Previous day" onClick={() => setOffset((o) => o - 1)}>
              <ChevronLeft aria-hidden />
            </Button>
            <Button variant="outline" className="h-10 rounded-full px-4" disabled={offset === 0} onClick={() => setOffset(0)}>
              Today
            </Button>
            <Button variant="outline" size="icon" className="size-10 rounded-full" aria-label="Next day" onClick={() => setOffset((o) => o + 1)}>
              <ChevronRight aria-hidden />
            </Button>
          </div>
        }
      />
      <h2 className="text-sm font-medium" aria-live="polite">
        {formatWeekday(day)}
      </h2>
      <QueryView
        query={query}
        what="the calendar"
        isEmpty={(d) => d.length === 0}
        empty={
          <EmptyState
            icon={CalendarDays}
            title="Nothing booked this day"
            description="Bookings appear here by crew member once a quote is accepted and scheduled."
            action={
              <Button variant="secondary" className="h-10 rounded-full px-4" onClick={() => setOffset((o) => o + 1)}>
                Check the next day
              </Button>
            }
          />
        }
      >
        {(jobs) => (
          <ul className="flex flex-col gap-3">
            {groupByAssignee(jobs).map(([assigneeId, list]) => (
              <li key={assigneeId} className="surface-card">
                <h3 className="px-5 pt-4 text-sm font-medium">
                  <PersonName id={assigneeId} />
                </h3>
                <ol className="flex flex-wrap gap-2 p-3 pt-2">
                  {list.map((job) => (
                    <li key={job.id} className="flex min-w-48 flex-1 flex-col gap-1 rounded-2xl bg-muted px-4 py-3 text-sm sm:max-w-64">
                      <span className="font-medium tabular-nums">
                        {formatTime(job.startsAt)} to {formatTime(job.endsAt)}
                      </span>
                      <span className="truncate">{job.customerName}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        <ServiceName id={job.serviceId} />
                      </span>
                      <JobStatusBadge status={job.status} className="self-start" />
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ul>
        )}
      </QueryView>
    </>
  );
}

export default function CalendarRoute() {
  return (
    <RouteGate routeId="calendar">
      <CalendarScreen />
    </RouteGate>
  );
}
