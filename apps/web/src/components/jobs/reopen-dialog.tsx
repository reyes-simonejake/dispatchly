import { zodResolver } from "@hookform/resolvers/zod";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { ReopenJobInput, ScheduleOverrideInput } from "@dispatchly/shared";
import type { Job } from "@/api/types";
import { ConflictList } from "@/components/schedule/conflict-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import { conflictFrom, type ConflictInfo } from "@/lib/schedule-conflict";
import { useJobMutations } from "./use-job-mutations";

const Step1 = z.object({ reason: ReopenJobInput.shape.reason, overrideReason: z.string() });
const Step2 = z.object({ reason: ReopenJobInput.shape.reason, overrideReason: ScheduleOverrideInput.shape.reason });
type Values = z.infer<typeof Step1>;

/**
 * Reopening clears the finish time and the on-site minutes (the pay basis), so a manager says why first (SEC-35).
 * Reopening also puts the job back on the crew's calendar at its booked time. If someone is busy then, the API answers
 * 409 `schedule_conflict`: this dialog says who and why, and a manager may repeat the SAME request with a second reason (`override`).
 * Everyone else just sees the clash. Only a finished job is offered this dialog.
 */
export function ReopenDialog({ job, open, onCancel, onDone }: { job: Pick<Job, "id" | "customerName" | "status" | "startsAt" | "endsAt"> | null; open: boolean; onCancel: () => void; onDone: () => void }) {
  const { reopen } = useJobMutations();
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const asking = conflict?.overrideAllowed === true;
  const form = useForm<Values>({
    resolver: (values, context, options) => zodResolver(asking ? Step2 : Step1)(values, context, options),
    defaultValues: { reason: "", overrideReason: "" },
  });
  const { errors } = form.formState;
  const pending = reopen.isPending;
  const close = () => {
    form.reset();
    setConflict(null);
    setProblem(null);
    reopen.reset();
    onCancel();
  };
  const submit = (v: Values) => {
    if (!job) return;
    setProblem(null);
    reopen.mutate(
      { job, reason: v.reason, ...(asking ? { override: { reason: v.overrideReason } } : {}) },
      {
        onSuccess: () => {
          form.reset();
          setConflict(null);
          onDone();
        },
        onError: (e) => {
          const again = conflictFrom(e);
          if (again) return setConflict(again);
          setConflict(null);
          setProblem(e.message);
        },
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && close()}>
      <DialogContent showCloseButton={false} className="max-h-[90svh] overflow-y-auto sm:max-w-md" data-testid="reopen-dialog">
        <DialogHeader>
          <DialogTitle>{conflict ? "The crew is busy then" : "Reopen this job?"}</DialogTitle>
          <DialogDescription className="break-words [overflow-wrap:anywhere]">
            {conflict
              ? `Reopening puts ${job?.customerName ?? "this job"} back at its booked time${job ? `, ${formatDateTime(job.startsAt)}` : ""}. ${conflict.overrideAllowed ? "You can still reopen it if you say why. The reason is saved with the job and your name." : "Only an owner or city manager can reopen over a clash. Ask one of them, or free up that time first."}`
              : `${job?.customerName ?? "This"}’s job goes back to “Cleaning now”, and its finish time is cleared. Only do this if it was finished by mistake. Say why, so there is a record.`}
          </DialogDescription>
        </DialogHeader>
        {conflict ? <ConflictList conflicts={conflict.conflicts} /> : null}
        {problem ? (
          <Alert data-testid="reopen-problem">
            <TriangleAlert aria-hidden />
            <AlertTitle>The job wasn’t reopened</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        ) : null}
        <form id="reopen-form" noValidate onSubmit={form.handleSubmit(submit)} className="grid gap-4">
          <Field data-invalid={Boolean(errors.reason)}>
            <FieldLabel htmlFor="reopen-reason">Why are you reopening it?</FieldLabel>
            <Textarea id="reopen-reason" rows={3} maxLength={500} readOnly={conflict !== null} placeholder="For example: tapped Finish by accident, the cleaner is still on site." aria-invalid={Boolean(errors.reason)} {...form.register("reason")} />
            <FieldDescription>At least 3 characters.</FieldDescription>
            <FieldError errors={[errors.reason]} />
          </Field>
          {asking ? (
            <Field data-invalid={Boolean(errors.overrideReason)}>
              <FieldLabel htmlFor="reopen-override-reason">Why reopen anyway?</FieldLabel>
              <Textarea id="reopen-override-reason" rows={3} maxLength={500} autoFocus placeholder="For example: Maria agreed to start 30 minutes later." aria-invalid={Boolean(errors.overrideReason)} {...form.register("overrideReason")} />
              <FieldDescription>At least 5 characters.</FieldDescription>
              <FieldError errors={[errors.overrideReason]} />
            </Field>
          ) : null}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close} disabled={pending}>
            Keep it finished
          </Button>
          {conflict && !asking ? null : (
            <Button type="submit" form="reopen-form" disabled={pending}>
              {pending ? "Reopening…" : asking ? "Reopen anyway" : "Reopen the job"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
