import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, ClipboardList, Lock, MapPin, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import type { CrewJobDetail } from "@dispatchly/shared";
import { p3 } from "@/api/phase3";
import { queries } from "@/api/queries";
import { EmptyState, ErrorState } from "@/components/states/states";
import { JobStatusLabel } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, formatDuration, formatTime } from "@/lib/format";
import { applyJobAnswer } from "@/lib/crew-cache";
import { finishBlockedMessage } from "@/lib/job-rules";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { addressText, hiddenSiteNote } from "./crew-job-card";
import { PhotoSection } from "./photo-section";

function Checklist({ job }: { job: CrewJobDetail }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const key = queries.crewJob(persona.id, job.id).queryKey;
  const locked = job.status !== "IN_PROGRESS" && job.status !== "SCHEDULED";
  /** Sets one step on the cached job and recounts, leaving every other step as it is on screen. */
  const mark = (itemId: string, done: boolean) =>
    queryClient.setQueryData<CrewJobDetail>(key, (old) => {
      if (!old) return old;
      const checklist = old.checklist.map((i) => (i.id === itemId ? { ...i, done } : i));
      return { ...old, checklist, checklistDone: checklist.filter((i) => i.done).length, requiredRemaining: checklist.filter((i) => i.required && !i.done).length };
    });
  const tick = useMutation({
    mutationKey: ["crew-tick", job.id],
    mutationFn: ({ itemId, done }: { itemId: string; done: boolean }) => p3.crew.tick(job.id, itemId, { done }),
    onMutate: async ({ itemId, done }) => {
      await queryClient.cancelQueries({ queryKey: key });
      mark(itemId, done);
    },
    // Undo only the step that failed: a snapshot would also wipe ticks made since.
    onError: (e, { itemId, done }) => {
      mark(itemId, !done);
      toast.error(e.message);
    },
    // A reply only knows the ticks the server had when it answered, and replies can arrive out of order. So nothing is
    // written from a reply; once the last tick is saved the job is read again and that is what the screen settles on.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [persona.id, "crew", "today"] });
      if (queryClient.isMutating({ mutationKey: ["crew-tick", job.id] }) <= 1) void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const total = job.checklist.length;
  return (
    <section aria-labelledby="check-title" className="surface-card grid gap-3 p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="check-title" className="text-base font-medium">
          Checklist
        </h2>
        <span className="text-xs text-muted-foreground nums" aria-live="polite">
          {job.checklistDone} of {total} done
        </span>
      </div>
      {total === 0 ? (
        <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">This job has no checklist.</p>
      ) : (
        <>
          <Progress value={(job.checklistDone / total) * 100} aria-label="Checklist progress" className="h-1.5" />
          <ul className="grid gap-1">
            {job.checklist.map((i) => (
              <li key={i.id}>
                <label className={cn("flex min-h-12 items-center gap-3 rounded-xl px-2 transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50", locked ? "opacity-80" : "cursor-pointer hover:bg-muted")}>
                  <input type="checkbox" className="peer sr-only" checked={i.done} disabled={locked} onChange={(e) => tick.mutate({ itemId: i.id, done: e.target.checked })} />
                  <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-full ring-1 transition-[background-color,scale] peer-active:scale-90", i.done ? "bg-primary ring-foreground/40" : "bg-card ring-border")}>
                    {i.done ? <Check className="size-4 text-primary-foreground" strokeWidth={2.5} /> : null}
                  </span>
                  <span className="grid min-w-0 flex-1">
                    <span className={cn("text-sm break-words", i.done && "text-muted-foreground line-through decoration-foreground/40")}>{i.label}</span>
                    {i.required && !i.done ? <span className="text-xs text-muted-foreground">Needed before you can finish</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Notes({ job, locked }: { job: CrewJobDetail; locked: boolean }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const [text, setText] = useState(job.notes ?? "");
  const save = useMutation({
    mutationFn: () => p3.crew.notes(job.id, { notes: text }),
    onSuccess: (fresh) => {
      const noteKey = queries.crewJob(persona.id, job.id).queryKey;
      queryClient.setQueryData<CrewJobDetail>(noteKey, (old) => applyJobAnswer(fresh, old, queryClient.isMutating({ mutationKey: ["crew-tick", job.id] }) > 0));
      toast.success("Note saved");
    },
    onError: (e) => toast.error(e.message),
  });
  if (locked && !job.notes) return null;
  return (
    <section aria-labelledby="note-title" className="surface-card grid gap-3 p-4 sm:p-5">
      <h2 id="note-title" className="text-base font-medium">
        Note for your manager
      </h2>
      <Textarea aria-labelledby="note-title" rows={3} maxLength={2000} value={text} disabled={locked} onChange={(e) => setText(e.target.value)} placeholder="Anything they should know: a broken lock, a pet, a stain that would not come out." />
      {locked ? null : (
        <Button type="button" variant="secondary" className="h-11 justify-self-start rounded-full" disabled={save.isPending || text.trim() === (job.notes ?? "")} onClick={() => save.mutate()}>
          {save.isPending ? "Saving…" : "Save note"}
        </Button>
      )}
    </section>
  );
}

function Loaded({ job }: { job: CrewJobDetail }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const key = queries.crewJob(persona.id, job.id).queryKey;
  // An answer must not undo a tick that is still being saved (a tick made while Start was waiting would snap back to "Needed").
  const done = (fresh: CrewJobDetail) => {
    const ticking = queryClient.isMutating({ mutationKey: ["crew-tick", job.id] }) > 0;
    queryClient.setQueryData<CrewJobDetail>(key, (old) => applyJobAnswer(fresh, old, ticking));
    void queryClient.invalidateQueries({ queryKey: [persona.id, "crew", "today"] });
    void queryClient.invalidateQueries({ queryKey: [persona.id, "crew", "range"] });
    // A re-read now could come back without the tick still being saved; the last tick re-reads the job when it settles.
    if (!ticking) void queryClient.invalidateQueries({ queryKey: key });
  };
  const start = useMutation({ mutationFn: () => p3.crew.start(job.id), onSuccess: (f) => (done(f), toast.success("Job started")), onError: (e) => toast.error(e.message) });
  const finish = useMutation({
    mutationFn: () => p3.crew.finish(job.id),
    onSuccess: (f) => (done(f), toast.success("Job finished. Well done.")),
    onError: (e) => {
      toast.error(e.message);
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const address = job.address ? addressText(job.address) : null;
  const hidden = address === null ? hiddenSiteNote(job) : null;
  // The window opens and closes by the clock: ask the server again at the next edge so the note never lingers.
  const jobKey = queries.crewJob(persona.id, job.id).queryKey;
  useEffect(() => {
    const edges = [job.site.opensAt, job.site.closesAt].flatMap((t) => (t ? [Date.parse(t) - Date.now()] : [])).filter((ms) => ms > 0 && ms < 2 ** 31 - 1);
    if (edges.length === 0) return;
    const t = setTimeout(() => void queryClient.invalidateQueries({ queryKey: jobKey }), Math.min(...edges) + 500);
    return () => clearTimeout(t);
  }, [job.site.opensAt, job.site.closesAt, queryClient, jobKey]);
  const closed = job.status === "DONE" || job.status === "PAID" || job.status === "CANCELLED";
  // The checklist shows a tick at once, before the server has it. "I'm finished" waits until every tick is saved, or the server would still count a step as open.
  const saving = useIsMutating({ mutationKey: ["crew-tick", job.id] }) > 0;
  const blocked = job.status === "IN_PROGRESS" ? finishBlockedMessage(job.requiredRemaining) : null;
  return (
    <>
      <div className="flex w-full max-w-xl min-w-0 flex-col gap-3 pb-4">
        <header className="grid gap-2 px-1">
          <Link to="/today" className="inline-flex min-h-11 items-center gap-1.5 self-start rounded-full text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            <ArrowLeft aria-hidden className="size-4" />
            Back to Today
          </Link>
          <div className="flex items-start justify-between gap-3">
            <div className="grid min-w-0 gap-0.5">
              <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] text-balance">{job.serviceName}</h1>
              <p className="text-sm text-muted-foreground nums">
                {formatDateTime(job.scheduledStart)} to {formatTime(job.scheduledEnd)}
              </p>
            </div>
            <JobStatusLabel status={job.status} />
          </div>
        </header>

        <section aria-labelledby="where-title" className="surface-card grid gap-3 p-4 sm:p-5">
          <h2 id="where-title" className="text-base font-medium">
            Where
          </h2>
          {job.address && address ? (
            <>
              <p className="text-sm break-words">{address}</p>
              {job.address.contactName ? <p className="text-sm text-muted-foreground">Meet: {job.address.contactName}</p> : null}
              {job.address.accessNotes ? <p className="rounded-xl bg-muted p-3 text-sm break-words">{job.address.accessNotes}</p> : null}
              <Button asChild variant="secondary" className="h-12 rounded-full">
                <a href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(address)}`} target="_blank" rel="noreferrer">
                  <MapPin aria-hidden />
                  Directions
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </Button>
            </>
          ) : hidden ? (
            <div className="flex items-start gap-2 rounded-xl bg-muted p-3 text-sm" data-testid="crew-address-hidden">
              <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p className="min-w-0 break-words">
                <span className="font-medium">{hidden.title}</span>
                <span className="block text-muted-foreground">{hidden.detail}</span>
              </p>
            </div>
          ) : null}
        </section>

        {job.status === "CANCELLED" ? (
          <EmptyState icon={ClipboardList} size="compact" title="This job was cancelled" description={job.cancelReason ?? "Your manager cancelled it. You don’t need to go."} />
        ) : (
          <>
            <Checklist job={job} />
            <PhotoSection job={job} locked={closed} />
            <Notes job={job} locked={closed} />
          </>
        )}
        {job.status === "DONE" || job.status === "PAID" ? (
          <p className="px-1 text-sm text-muted-foreground nums">
            Finished {job.completedAt ? formatDateTime(job.completedAt) : ""}
            {job.onSiteMinutes ? `, ${formatDuration(job.onSiteMinutes)} on site` : ""}.
          </p>
        ) : null}
      </div>
      {job.status === "SCHEDULED" || job.status === "IN_PROGRESS" ? <div aria-hidden className="h-24 md:hidden" /> : null}
      {job.status === "SCHEDULED" || job.status === "IN_PROGRESS" ? (
        <div className="fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-30 rounded-3xl glass p-2 shadow-pop md:static md:z-auto md:max-w-xl md:rounded-none md:border-0 md:bg-transparent md:p-0 md:shadow-none md:backdrop-blur-none" data-testid="crew-action-bar">
          <div className="mx-auto grid max-w-xl gap-1.5">
            {job.status === "SCHEDULED" ? (
              <Button size="lg" className="h-14 w-full rounded-full text-base active:scale-[0.98]" disabled={start.isPending} onClick={() => start.mutate()}>
                <Play aria-hidden />
                {start.isPending ? "Starting…" : "Start cleaning"}
              </Button>
            ) : (
              <>
                <Button size="lg" className="h-14 w-full rounded-full text-base active:scale-[0.98] disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100" disabled={finish.isPending || saving || blocked !== null} aria-describedby={blocked ? "finish-reason" : saving ? "finish-saving" : undefined} onClick={() => finish.mutate()}>
                  <Check aria-hidden />
                  {finish.isPending ? "Finishing…" : "I’m finished"}
                </Button>
                {blocked ? (
                  <p id="finish-reason" className="text-center text-sm text-muted-foreground" data-testid="finish-reason">
                    {blocked}
                  </p>
                ) : saving ? (
                  <p id="finish-saving" role="status" className="text-center text-sm text-muted-foreground">
                    Saving your last tick…
                  </p>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** One job on a phone. Everything here comes from the crew view, which has no price, customer or other crew in it. */
export function CrewJobPage() {
  const { jobId = "" } = useParams();
  const { persona } = useSession();
  const query = useQuery({ ...queries.crewJob(persona.id, jobId), enabled: Boolean(jobId) });
  if (query.isPending) {
    return (
      <div role="status" className="grid w-full max-w-xl gap-3">
        <span className="sr-only">Loading the job…</span>
        <Skeleton className="h-16 rounded-2xl" />
        <Skeleton className="h-40 rounded-2xl" />
        <Skeleton className="h-52 rounded-2xl" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="w-full max-w-xl">
        <ErrorState error={query.error} onRetry={() => void query.refetch()} what="this job" />
        <Button asChild variant="secondary" className="mt-3 h-11 rounded-full">
          <Link to="/today">Back to Today</Link>
        </Button>
      </div>
    );
  }
  return <Loaded job={query.data} />;
}
