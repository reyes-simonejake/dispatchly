import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, Play, Sun } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { api } from "@/api";
import { queries } from "@/api/queries";
import type { Job, JobStatus } from "@/api/types";
import { EmptyState, LoadingState, QueryView } from "@/components/states/states";
import { JobStatusLabel } from "@/components/status";
import { HoldButton } from "@/components/today/hold-button";
import { Checklist, PhotoTile, RunningLate } from "@/components/today/job-extras";
import { Button } from "@/components/ui/button";
import { dayRange, formatTime, formatWeekday } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { undoToast } from "@/lib/optimistic";
import { useScope, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { RouteGate } from "./route-gate";

const NEXT: Partial<Record<JobStatus, { to: JobStatus; label: string; done: string }>> = {
  SCHEDULED: { to: "IN_PROGRESS", label: "Start cleaning", done: "Job started" },
  IN_PROGRESS: { to: "DONE", label: "I’m finished", done: "Job finished" },
};

interface JobCardProps {
  job: Job;
  /** Only the next job to act on gets the accent button; the rest stay quiet. */
  isNext: boolean;
  onAdvance: (job: Job) => void;
  pending: boolean;
}

function JobCard({ job, isNext, onAdvance, pending }: JobCardProps) {
  const lk = useLookups();
  const next = NEXT[job.status];
  const finished = job.status === "DONE" || job.status === "PAID";
  return (
    <li
      className={cn(
        "surface-card flex min-w-0 flex-col gap-4 p-5",
        job.status === "IN_PROGRESS" && "ring-2 ring-ink",
        finished && "bg-card/60",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="grid min-w-0 gap-0.5">
          <span className="text-2xl font-normal tracking-[-0.02em] nums">
            <span className="whitespace-nowrap">{formatTime(job.startsAt).replace(/\s/g, "\u00a0")}</span> to <span className="whitespace-nowrap">{formatTime(job.endsAt).replace(/\s/g, "\u00a0")}</span>
          </span>
          <span className="text-sm text-muted-foreground">{lk.service(job.serviceId)}</span>
        </div>
        <JobStatusLabel status={job.status} />
      </div>
      <div className="grid min-w-0 gap-0.5">
        <span className="line-clamp-2 font-medium break-words" title={job.customerName}>
          {job.customerName}
        </span>
        <a
          href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(job.address)}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex max-w-full items-start gap-1.5 self-start rounded-sm pointer-coarse:min-h-11 pointer-coarse:py-2.5 text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4"
        >
          <MapPin className="mt-0.5 shrink-0" aria-hidden />
          <span className="line-clamp-3 min-w-0 break-all" title={job.address}>
            {job.address}
          </span>
        </a>
      </div>
      {job.status === "IN_PROGRESS" ? (
        <>
          <Checklist job={job} />
          <PhotoTile job={job} />
        </>
      ) : null}
      {next?.to === "DONE" ? (
        <HoldButton disabled={pending} onConfirm={() => onAdvance(job)} doneLabel="Finished">
          Hold to finish
        </HoldButton>
      ) : next ? (
        <Button
          size="lg"
          variant={isNext ? "default" : "secondary"}
          className="h-14 w-full rounded-full text-base active:scale-[0.98]"
          disabled={pending}
          onClick={() => onAdvance(job)}
        >
          <Play aria-hidden />
          {next.label}
        </Button>
      ) : null}
      {isNext && job.status === "SCHEDULED" ? <RunningLate job={job} /> : null}
    </li>
  );
}

/** Phone-first home for staff and subcontractors: today's jobs, in order. */
function TodayScreen() {
  const { persona } = useSession();
  const scope = useScope();
  const queryClient = useQueryClient();
  const [today] = useState(() => new Date());
  const range = dayRange(today);
  const options = queries.jobs(scope, range);
  const query = useQuery(options);

  // Optimistic: the card changes on tap; on failure it rolls back and says why.
  const advance = useMutation({
    mutationFn: ({ job, to }: { job: Job; to: JobStatus; done: string }) => api.jobs.setStatus(job.id, to),
    onMutate: async ({ job, to }) => {
      await queryClient.cancelQueries({ queryKey: options.queryKey });
      const previous = queryClient.getQueryData(options.queryKey);
      queryClient.setQueryData(options.queryKey, (old) => old?.map((j) => (j.id === job.id ? { ...j, status: to } : j)));
      return { previous };
    },
    onError: (error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(options.queryKey, context.previous);
      toast.error(error.message);
    },
    onSuccess: (_updated, { job, done }) =>
      undoToast(done, () =>
        void api.jobs.setStatus(job.id, job.status).then(
          () => queryClient.invalidateQueries({ queryKey: [persona.id, "jobs"] }),
          (e: Error) => toast.error(e.message),
        ),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [persona.id, "jobs"] }),
  });

  function onAdvance(job: Job) {
    const next = NEXT[job.status];
    if (next) advance.mutate({ job, to: next.to, done: next.done });
  }

  const upcoming = query.data?.filter((j) => j.status === "SCHEDULED" || j.status === "IN_PROGRESS") ?? [];
  // A job already under way comes first; otherwise the earliest scheduled one.
  const nextJobId = (upcoming.find((j) => j.status === "IN_PROGRESS") ?? upcoming[0])?.id;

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
            description="When your manager books you for a cleaning, it shows up here with the address and a Start button."
            action={
              <Button asChild variant="secondary" className="h-10 rounded-full px-4">
                <Link to="/jobs">See all my jobs</Link>
              </Button>
            }
          />
        }
      >
        {(jobs) => (
          <ol className="flex w-full max-w-xl min-w-0 flex-col gap-3" aria-label="Today’s jobs">
            {jobs.map((job) => (
              <JobCard
                key={job.id}
                job={job}
                isNext={job.id === nextJobId}
                onAdvance={onAdvance}
                pending={advance.isPending && advance.variables?.job.id === job.id}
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
