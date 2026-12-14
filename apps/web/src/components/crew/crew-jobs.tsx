import { useQuery } from "@tanstack/react-query";
import { CalendarDays } from "lucide-react";
import { useState } from "react";
import { queries } from "@/api/queries";
import { EmptyState, LoadingState, QueryView } from "@/components/states/states";
import { LinkButton } from "@/components/link-button";
import { PageHeader } from "@/components/page-header";
import { formatWeekday } from "@/lib/format";
import { useSession } from "@/lib/session";
import { CrewJobCard } from "./crew-job-card";

/** "My jobs" for cleaners and partner teams: the next two weeks, grouped by day. Same price-free view as Today. */
export function CrewJobsScreen() {
  const { persona } = useSession();
  const [range] = useState(() => {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    return { from: from.toISOString(), to: new Date(from.getTime() + 14 * 86_400_000).toISOString() };
  });
  const query = useQuery(queries.crewRange(persona.id, range));
  return (
    <>
      <PageHeader title="My jobs" description="Your cleanings for the next two weeks." />
      <QueryView
        query={query}
        what="your jobs"
        isEmpty={(d) => d.length === 0}
        loading={<LoadingState rows={3} label="Loading your jobs" />}
        empty={<EmptyState icon={CalendarDays} title="No jobs in the next two weeks" description="When your manager books you for a cleaning, it shows up here and on your Today page." action={<LinkButton to="/today">Go to Today</LinkButton>} />}
      >
        {(jobs) => {
          const byDay = new Map<string, typeof jobs>();
          for (const j of jobs) byDay.set(new Date(j.scheduledStart).toDateString(), [...(byDay.get(new Date(j.scheduledStart).toDateString()) ?? []), j]);
          const days = [...byDay];
          return (
            <div className="grid w-full max-w-xl gap-5">
              {days.map(([day, list]) => (
                <section key={day} aria-label={formatWeekday(new Date(day))} className="grid gap-2">
                  <h2 className="px-1 text-sm font-medium text-muted-foreground">{formatWeekday(new Date(day))}</h2>
                  <ol className="grid gap-3">
                    {list.map((j) => (
                      <CrewJobCard key={j.id} job={j} />
                    ))}
                  </ol>
                </section>
              ))}
            </div>
          );
        }}
      </QueryView>
    </>
  );
}
