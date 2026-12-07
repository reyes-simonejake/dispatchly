import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { JobStatus } from "@dispatchly/shared";
import { api } from "@/api";
import type { Job } from "@/api/types";
import { JOB_STATUS } from "@/components/status";
import { formatTime } from "@/lib/format";
import { invalidate, patchLists, replaceById, undoToast } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

type StatusVars = { job: Pick<Job, "id" | "customerName" | "status">; status: JobStatus; undo?: boolean };
type ScheduleVars = { job: Job; startsAt: string; endsAt: string; assigneeId: string; message: string; warning?: string; undo?: boolean };

/**
 * Job changes, applied to the screen at once and rolled back if the server says no.
 * Every change confirms with an Undo toast; an undo is itself a change without one.
 */
export function useJobMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const key = [persona.id, "jobs"];
  const settle = () => invalidate(queryClient, persona.id, "jobs", "dashboard", "invoices", "notifications");

  const status = useMutation({
    mutationFn: ({ job, status }: StatusVars) => api.jobs.setStatus(job.id, status),
    onMutate: async ({ job, status }) => ({ rollback: await patchLists<Job>(queryClient, key, replaceById<Job>(job.id, { status })) }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (_j, { job, status: next, undo }) => {
      if (undo) return toast.success(`Put back to ${JOB_STATUS[next].label}`);
      undoToast(`${job.customerName}: ${JOB_STATUS[next].label}`, () => status.mutate({ job: { ...job, status: next }, status: job.status, undo: true }));
    },
    onSettled: settle,
  });

  const schedule = useMutation({
    mutationFn: ({ job, startsAt, endsAt, assigneeId }: ScheduleVars) => api.jobs.schedule(job.id, { startsAt, endsAt, assigneeId }),
    onMutate: async ({ job, startsAt, endsAt, assigneeId }) => ({ rollback: await patchLists<Job>(queryClient, key, replaceById<Job>(job.id, { startsAt, endsAt, assigneeId })) }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (_j, { job, startsAt, endsAt, assigneeId, message, warning, undo }) => {
      if (undo) return toast.success(`Put ${job.customerName} back at ${formatTime(startsAt)}`);
      undoToast(
        message,
        () => schedule.mutate({ job: { ...job, startsAt, endsAt, assigneeId }, startsAt: job.startsAt, endsAt: job.endsAt, assigneeId: job.assigneeId, message: "", undo: true }),
        warning,
      );
    },
    onSettled: settle,
  });

  return { status, schedule };
}
