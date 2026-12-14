import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Play, Sun } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import type { CrewJobView } from "@dispatchly/shared";
import { p3 } from "@/api/phase3";
import { queries } from "@/api/queries";
import { CrewJobCard } from "@/components/crew/crew-job-card";
import { EmptyState, LoadingState, QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { formatWeekday } from "@/lib/format";
import { useSession } from "@/lib/session";
import { RouteGate } from "./route-gate";

/** Phone-first home for cleaners and partner teams: today's jobs in order, with one big button for what to do next. */
function TodayScreen() {
  const { persona } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [today] = useState(() => new Date());
  const query = useQuery(queries.crewToday(persona.id));

  const start = useMutation({
    mutationFn: (job: CrewJobView) => p3.crew.start(job.id),
    onSuccess: (_d, job) => {
      toast.success("Job started");
      void queryClient.invalidateQueries({ queryKey: [persona.id, "crew"] });
      void navigate(`/today/${job.id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  const upcoming = query.data?.filter((j) => j.status === "SCHEDULED" || j.status === "IN_PROGRESS") ?? [];
  const nextJob = upcoming.find((j) => j.status === "IN_PROGRESS") ?? upcoming[0];

  return (
    <>
      <header className="flex max-w-xl flex-col gap-1">
        <p className="text-sm text-muted-foreground">{formatWeekday(today)}</p>
        <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] sm:text-[2rem]">
          {query.data ? (query.data.length === 0 ? "Nothing booked for today" : upcoming.length === 0 ? "You’re all done for today" : `${upcoming.length} ${upcoming.length === 1 ? "job" : "jobs"} to go`) : "Today"}
        </h1>
      </header>
      <QueryView
        query={query}
        what="your jobs"
        isEmpty={(d) => d.length === 0}
        loading={<LoadingState rows={3} label="Loading today’s jobs" />}
        empty={
          <EmptyState
            icon={Sun}
            title="No jobs today"
            description="When your manager books you for a cleaning, it shows up here with the address, a checklist and a Start button."
            action={
              <Button asChild variant="secondary" className="h-11 rounded-full px-4">
                <Link to="/jobs">See my next jobs</Link>
              </Button>
            }
          />
        }
      >
        {(jobs) => (
          <ol className="flex w-full max-w-xl min-w-0 flex-col gap-3" aria-label="Today’s jobs">
            {jobs.map((job) => (
              <CrewJobCard
                key={job.id}
                job={job}
                highlight={job.id === nextJob?.id && job.status !== "IN_PROGRESS"}
                action={
                  job.status === "SCHEDULED" ? (
                    <Button size="lg" variant={job.id === nextJob?.id ? "default" : "secondary"} className="h-14 w-full rounded-full text-base active:scale-[0.98]" disabled={start.isPending} onClick={() => start.mutate(job)}>
                      <Play aria-hidden />
                      Start cleaning
                    </Button>
                  ) : job.status === "IN_PROGRESS" ? (
                    <Button asChild size="lg" className="h-14 w-full rounded-full text-base active:scale-[0.98]">
                      <Link to={`/today/${job.id}`}>
                        Continue: checklist and photos
                        <ArrowRight aria-hidden />
                      </Link>
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </ol>
        )}
      </QueryView>
    </>
  );
}

export default function TodayRoute() {
  return (
    <RouteGate routeId="today">
      <TodayScreen />
    </RouteGate>
  );
}
