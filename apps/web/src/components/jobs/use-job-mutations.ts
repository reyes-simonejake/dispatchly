import { ApiError } from "@/api/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { JobStatus } from "@dispatchly/shared";
import { p3 } from "@/api/phase3";
import type { Job } from "@/api/types";
import { ConflictDeclined, useScheduleGuard } from "@/components/schedule/schedule-guard";
import { JOB_STATUS } from "@/components/status";
import { formatTime } from "@/lib/format";
import { invalidate, patchLists, replaceById, undoToast } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

type StatusVars = { job: Pick<Job, "id" | "customerName" | "status">; to: "IN_PROGRESS" | "DONE" };
type ScheduleVars = { job: Job; startsAt: string; endsAt: string; assigneeId: string; message: string; warning?: string; undo?: boolean };

const quiet = (e: unknown) => !(e instanceof ConflictDeclined);

/**
 * Job changes for managers, shown on screen at once and rolled back if the server says no.
 * Clashes open the shared clash dialog; the server always has the last word (one step at a time, checklist before DONE).
 */
export function useJobMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const guard = useScheduleGuard();
  const key = [persona.id, "jobs"];
  const settle = () => invalidate(queryClient, persona.id, "jobs", "dashboard", "invoices", "notifications");

  const status = useMutation({
    mutationFn: ({ job, to }: StatusVars) => p3.jobs.transition(job.id, { to }),
    onMutate: async ({ job, to }) => ({ rollback: await patchLists<Job>(queryClient, key, replaceById<Job>(job.id, { status: to as JobStatus })) }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (_j, { job, to }) => toast.success(`${job.customerName}: ${JOB_STATUS[to].label}`),
    onSettled: settle,
  });

  /**
   * Reopen a finished job. Not optimistic: the API may answer 409 `schedule_conflict`, which the reopen dialog shows and a manager may
   * override, so nothing moves on screen until the job really is open again. Errors are left to the dialog.
   */
  const reopen = useMutation({
    mutationFn: ({ job, reason, override }: { job: Pick<Job, "id" | "customerName">; reason: string; override?: { reason: string } }) => p3.jobs.reopen(job.id, { reason, ...(override ? { override } : {}) }),
    onSuccess: async (_j, { job }) => {
      await patchLists<Job>(queryClient, key, replaceById<Job>(job.id, { status: "IN_PROGRESS" as JobStatus }));
      toast.success(`${job.customerName} is open again`);
    },
    onSettled: settle,
  });

  const cancel = useMutation({
    mutationFn: ({ job, reason }: { job: Pick<Job, "id" | "customerName">; reason: string }) => p3.jobs.cancel(job.id, { reason }),
    onSuccess: (_d, { job }) => toast.success(`Cancelled the job for ${job.customerName}`),
    onError: (e) => toast.error(e.message),
    onSettled: settle,
  });

  const schedule = useMutation({
    mutationFn: ({ job, startsAt, endsAt, assigneeId }: ScheduleVars) =>
      guard.attempt(async (override) => {
        const timeChanged = startsAt !== job.startsAt || endsAt !== job.endsAt;
        const swap = Boolean(assigneeId) && assigneeId !== job.assigneeId;
        const ov = override ? { override } : {};
        if (!swap) {
          if (timeChanged) await p3.jobs.reschedule(job.id, { startsAt, endsAt, ...ov });
          return;
        }
        // Same time, new person (the lane drag): one call. The old person leaves and the new one takes the lead in the same step,
        // and only the new person is checked, so there is nothing to put back if it is refused.
        if (!timeChanged && job.assigneeId) {
          await p3.jobs.reassign(job.id, { fromUserId: job.assigneeId, toUserId: assigneeId, ...ov });
          return;
        }
        // A new person and a new time: the old lead steps off first, so only the new person is checked at the new time.
        // If a step is refused, everything is put back, so the job is never left without a cleaner.
        let moved = false;
        if (job.assigneeId) {
          // Already off the job (a refused earlier try, or someone else changed it): nothing to undo.
          await p3.jobs.unassign(job.id, job.assigneeId).catch((e: unknown) => {
            if (!(e instanceof ApiError && e.status === 404)) throw e;
          });
        }
        try {
          if (timeChanged) {
            await p3.jobs.reschedule(job.id, { startsAt, endsAt, ...ov });
            moved = true;
          }
          await p3.jobs.assign(job.id, { userId: assigneeId, isLead: true, ...ov });
        } catch (error) {
          try {
            if (moved) await p3.jobs.reschedule(job.id, { startsAt: job.startsAt, endsAt: job.endsAt });
            if (job.assigneeId) await p3.jobs.assign(job.id, { userId: job.assigneeId, isLead: true });
          } catch {
            // The screen refreshes from the server when this settles, so what is shown stays true.
          }
          throw error;
        }
      }, `${job.customerName} at ${formatTime(startsAt)}`),
    onMutate: async ({ job, startsAt, endsAt, assigneeId }) => ({ rollback: await patchLists<Job>(queryClient, key, replaceById<Job>(job.id, { startsAt, endsAt, assigneeId })) }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      if (quiet(e)) toast.error(e.message);
      else toast("Left where it was.");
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

  return { status, schedule, cancel, reopen };
}
