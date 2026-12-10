import { TriangleAlert } from "lucide-react";
import { Link } from "react-router";
import type { Job } from "@/api/types";
import { PersonAvatar } from "@/components/common/person-avatar";
import { JOB_STATUS } from "@/components/status";
import { formatTime } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import type { CalendarPerson } from "./day-timeline";
import { clashesWith, TONE } from "./geometry";

const DAY = 86_400_000;
const head = new Intl.DateTimeFormat("en-PH", { weekday: "short", day: "numeric", month: "short" });
const MAX_CHIPS = 3;

/**
 * The week at a glance: one row per cleaner, one column per day, each job a chip.
 * Click a day's heading to open that day on the timeline, where jobs can be moved.
 */
export function WeekGrid({ jobs, weekStart, people, onOpenDay }: { jobs: Job[]; weekStart: Date; people: CalendarPerson[]; onOpenDay: (date: Date) => void }) {
  const lk = useLookups();
  const days = Array.from({ length: 7 }, (_, i) => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i));
  const todayKey = new Date(useNow()).toDateString();
  const ids = new Set([...people.map((p) => p.id), ...jobs.map((j) => j.assigneeId)]);
  const rows = [...ids].map((id) => ({ id, name: lk.person(id) ?? people.find((p) => p.id === id)?.name ?? "No one yet" })).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section aria-label="Jobs this week by cleaner" className="surface-card p-2 sm:p-3">
      <div className="max-h-[calc(100svh-15rem)] min-h-72 overflow-auto rounded-[calc(var(--radius-card-size)-0.5rem)]">
        <table className="w-full min-w-[65rem] table-fixed border-separate border-spacing-0 text-sm">
          <caption className="sr-only">Each cleaner’s jobs for the week. Choose a day to see it hour by hour.</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky top-0 left-0 z-30 h-11 w-36 bg-muted sm:w-52 pl-4 text-left text-[13px] font-normal text-muted-foreground">
                Cleaner
              </th>
              {days.map((d) => (
                <th key={d.toISOString()} scope="col" className="sticky top-0 z-20 h-11 bg-muted px-1 font-normal">
                  <button
                    type="button"
                    onClick={() => onOpenDay(d)}
                    aria-label={`Open ${head.format(d)} hour by hour`}
                    className={cn(
                      "inline-flex h-8 w-full items-center pointer-coarse:h-11 justify-center rounded-lg px-2 text-xs nums outline-none transition-colors hover:bg-card focus-visible:ring-3 focus-visible:ring-ring/50",
                      d.toDateString() === todayKey ? "bg-ink font-medium text-ink-foreground hover:bg-ink" : "text-muted-foreground",
                    )}
                  >
                    {head.format(d)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const mine = jobs.filter((j) => j.assigneeId === row.id);
              return (
                <tr key={row.id}>
                  <th scope="row" className="sticky left-0 z-10 border-b border-border bg-(--row-bg) py-2 pl-4 text-left font-normal">
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span className="hidden sm:contents">
                        <PersonAvatar name={row.name} size="sm" />
                      </span>
                      <span className="grid min-w-0">
                        <span className="truncate font-medium">{row.name}</span>
                        <span className="text-xs text-muted-foreground nums">{mine.filter((j) => j.status !== "CANCELLED").length} {mine.filter((j) => j.status !== "CANCELLED").length === 1 ? "job" : "jobs"}</span>
                      </span>
                    </span>
                  </th>
                  {days.map((d) => {
                    const start = d.getTime();
                    const list = mine.filter((j) => Date.parse(j.startsAt) >= start && Date.parse(j.startsAt) < start + DAY).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
                    const extra = list.length - MAX_CHIPS;
                    return (
                      <td key={start} className="border-b border-l border-border bg-(--row-bg) p-1.5 align-top">
                        <ul className="grid gap-1">
                          {list.slice(0, MAX_CHIPS).map((j) => {
                            const clash = j.status !== "CANCELLED" && clashesWith(j, list).length > 0;
                            const Icon = clash ? TriangleAlert : JOB_STATUS[j.status].icon;
                            return (
                              <li key={j.id}>
                                <Link
                                  to={`/jobs?open=${j.id}`}
                                  className={cn(
                                    "relative flex h-7 min-w-0 items-center gap-1 pointer-coarse:h-11 rounded-md px-1.5 text-[11px] outline-none transition-[translate,box-shadow] hover:-translate-y-px hover:shadow-pop focus-visible:ring-3 focus-visible:ring-ring/50",
                                    TONE[j.status],
                                    clash && "outline-2 outline-offset-1 outline-dashed outline-foreground",
                                  )}
                                >
                                  <Icon aria-hidden className="size-3 shrink-0" />
                                  <span className="sr-only">{`${formatTime(j.startsAt)}, ${j.customerName}, ${JOB_STATUS[j.status].label}${clash ? ", clashes with another job" : ""}`}</span>
                                  <span aria-hidden className="shrink-0 nums">{formatTime(j.startsAt)}</span>
                                  <span aria-hidden className="truncate">{j.customerName}</span>
                                </Link>
                              </li>
                            );
                          })}
                          {extra > 0 ? (
                            <li>
                              <button type="button" onClick={() => onOpenDay(d)} className="h-6 rounded-md px-1.5 pointer-coarse:h-11 text-[11px] text-muted-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
                                {extra} more
                              </button>
                            </li>
                          ) : null}
                        </ul>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
