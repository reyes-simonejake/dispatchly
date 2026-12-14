import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { queries } from "@/api/queries";
import type { Job } from "@/api/types";
import { type CalendarPerson, DayTimeline } from "@/components/calendar/day-timeline";
import { TONE } from "@/components/calendar/geometry";
import { WeekGrid } from "@/components/calendar/week-grid";
import { iconButtonClass } from "@/components/common/icon-button";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { EmptyState, EmptyStrip, QueryView } from "@/components/states/states";
import { JOB_STATUS } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { dayRange, formatWeekday } from "@/lib/format";
import { useScope, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { RouteGate, ScreenHeader } from "./route-gate";

type View = "day" | "week";
const weekLabel = new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short" });
/** Monday of the week `d` falls in. */
const mondayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));

/** Everyone who can take a job. The demo reads its staff list; the real API gives people (with their cities) in the reference data. */
function useCrewPeople(cityId: string | null, enabled: boolean): CalendarPerson[] {
  const scope = useScope();
  const staff = useQuery({ ...queries.staff(scope), enabled: enabled && __USE_MOCKS__ });
  const { persona } = useSession();
  const ref = useQuery(queries.reference(persona.id));
  if (__USE_MOCKS__) return (staff.data ?? []).filter((m) => m.active && m.kind !== "CITY_MANAGER").map(({ id, name, cityId: c }) => ({ id, name, cityId: c }));
  return (ref.data?.people ?? [])
    .filter((p) => (p.role === "STAFF" || p.role === "SUBCONTRACTOR") && (cityId === null || (p.cityIds ?? []).includes(cityId)))
    .map((p) => ({ id: p.id, name: p.name, cityId: cityId ?? p.cityIds?.[0] ?? "" }));
}

const LEGEND: Job["status"][] = ["SCHEDULED", "IN_PROGRESS", "DONE", "CANCELLED"];

/** Day/week switcher row: the same 36px controls as the list toolbars, with the legend on the right. */
function CalendarToolbar({ view, setView, day, today, offset, setOffset }: { view: View; setView: (v: View) => void; day: Date; today: Date; offset: number; setOffset: (n: number) => void }) {
  const control = iconButtonClass("sm", "size-9 rounded-lg border border-border bg-card hover:bg-muted pointer-coarse:size-11 [&_svg]:size-4");
  const step = view === "week" ? 7 : 1;
  const monday = mondayOf(day);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  const thisWeek = mondayOf(today).toDateString() === monday.toDateString();
  const near = offset === 0 ? "Today, " : offset === 1 ? "Tomorrow, " : offset === -1 ? "Yesterday, " : "";
  const label = view === "week" ? `${thisWeek ? "This week, " : ""}${weekLabel.format(monday)} – ${weekLabel.format(sunday)}` : `${near}${formatWeekday(day)}`;
  const atHome = view === "week" ? thisWeek : offset === 0;
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={view === "week" ? "Choose a week" : "Choose a day"}>
        <SegmentTabs
          label="Show"
          className="max-sm:w-full max-sm:bg-card max-sm:*:data-[slot=toggle-group-item]:flex-1"
          value={view}
          onChange={(v) => setView(v as View)}
          segments={[
            { value: "day", label: "Day" },
            { value: "week", label: "Week" },
          ]}
        />
        <div className="flex items-center gap-2 max-sm:w-full">
          <button type="button" className={control} aria-label={view === "week" ? "Week before" : "Day before"} onClick={() => setOffset(offset - step)}>
            <ChevronLeft aria-hidden />
          </button>
          <span className="inline-flex min-h-9 min-w-0 flex-1 items-center justify-center rounded-lg bg-card px-3 text-center text-sm leading-tight font-medium text-balance pointer-coarse:min-h-11 sm:min-w-56" aria-live="polite">
            {label}
          </span>
          <button type="button" className={control} aria-label={view === "week" ? "Week after" : "Day after"} onClick={() => setOffset(offset + step)}>
            <ChevronRight aria-hidden />
          </button>
        </div>
        {atHome ? null : (
          <Button variant="outline" size="sm" onClick={() => setOffset(0)}>
            {view === "week" ? "Back to this week" : "Back to today"}
          </Button>
        )}
      </div>
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="What the colours mean">
        {LEGEND.map((st) => {
          const Icon = JOB_STATUS[st].icon;
          return (
            <li key={st} className="flex items-center gap-1.5">
              <span aria-hidden className={cn("grid size-5 place-items-center rounded-md [&_svg]:size-3", TONE[st])}>
                <Icon />
              </span>
              {JOB_STATUS[st].label}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CalendarSkeleton() {
  return (
    <div role="status" className="surface-card grid gap-2 p-3">
      <span className="sr-only">Loading the day’s jobs…</span>
      <Skeleton className="h-11 rounded-lg" />
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-16 rounded-lg" style={{ opacity: 1 - i * 0.1 }} />
      ))}
    </div>
  );
}

function CalendarScreen() {
  const scope = useScope();
  const { persona } = useSession();
  const canEdit = persona.role === "ADMIN" || persona.role === "CITY_MANAGER";
  const [today] = useState(() => new Date());
  // View and day offset live in the URL (?view=week&day=7) so a shared link opens the same thing.
  const [params, setParams] = useSearchParams();
  const offset = Number.parseInt(params.get("day") ?? "0", 10) || 0;
  const view: View = params.get("view") === "week" ? "week" : "day";
  const write = (nextView: View, nextOffset: number) => {
    const p: Record<string, string> = {};
    if (nextView === "week") p.view = "week";
    if (nextOffset !== 0) p.day = String(nextOffset);
    setParams(p, { replace: true });
  };
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
  const monday = mondayOf(day);
  const range = view === "week" ? { from: monday.toISOString(), to: new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7).toISOString() } : dayRange(day);
  const query = useQuery(queries.jobs(scope, range));
  // Everyone who can take a job, so you can drop or book onto someone with a free day.
  const people = useCrewPeople(scope.cityId, canEdit);
  const openDay = (d: Date) => write("day", Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000));

  return (
    <>
      <ScreenHeader routeId="calendar" />
      <CalendarToolbar view={view} setView={(v) => write(v, offset)} day={day} today={today} offset={offset} setOffset={(n) => write(view, n)} />
      {canEdit && view === "day" ? (
        <p className="-mt-2 text-xs text-muted-foreground">Drag a job to move it, drag its edge to change the length, or click an empty spot to book one. Every change can be undone.</p>
      ) : null}
      <QueryView
        query={query}
        what="the calendar"
        isEmpty={(d) => d.length === 0 && people.length === 0}
        loading={<CalendarSkeleton />}
        empty={
          <EmptyState
            icon={CalendarDays}
            title={view === "week" ? "No jobs booked this week" : "No jobs booked this day"}
            description="When a job is booked, it shows up here next to the cleaner doing it."
            action={
              <Button variant="secondary" className="h-10 rounded-full px-4" onClick={() => write(view, offset + (view === "week" ? 7 : 1))}>
                {view === "week" ? "Look at the next week" : "Look at the next day"}
              </Button>
            }
          />
        }
      >
        {(jobs: Job[]) => (
          <>
            {jobs.length === 0 ? (
              <EmptyStrip
                icon={CalendarDays}
                title={view === "week" ? "No jobs booked this week." : "No jobs booked this day."}
                description={canEdit && view === "day" ? "Click an empty spot on the grid to book one." : "Jobs show up next to the cleaner doing them."}
                action={
                  <Button variant="secondary" className="h-9 rounded-full px-4" onClick={() => write(view, offset + (view === "week" ? 7 : 1))}>
                    {view === "week" ? "Next week" : "Next day"}
                  </Button>
                }
              />
            ) : null}
            {view === "week" ? (
              <WeekGrid jobs={jobs} weekStart={monday} people={people} onOpenDay={openDay} />
            ) : (
              <DayTimeline jobs={jobs} day={day} isToday={offset === 0} people={people} canEdit={canEdit} />
            )}
          </>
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
