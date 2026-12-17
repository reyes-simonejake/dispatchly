import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { ReopenJobInput } from "@dispatchly/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";

/**
 * Reopening clears the finish time and the on-site minutes (the pay basis), so a manager says why first (SEC-35).
 * The reason is validated with the contract's own schema and saved with the job's history.
 */
export function ReopenDialog({ customerName, open, pending, onSubmit, onCancel }: { customerName: string; open: boolean; pending: boolean; onSubmit: (reason: string) => void; onCancel: () => void }) {
  const form = useForm<ReopenJobInput>({ resolver: zodResolver(ReopenJobInput), defaultValues: { reason: "" } });
  const error = form.formState.errors.reason;
  const close = () => {
    form.reset();
    onCancel();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && close()}>
      <DialogContent showCloseButton={false} className="sm:max-w-md" data-testid="reopen-dialog">
        <DialogHeader>
          <DialogTitle>Reopen this job?</DialogTitle>
          <DialogDescription>
            {customerName}’s job goes back to “Cleaning now”, and its finish time is cleared. Only do this if it was finished by mistake. Say why, so there is a record.
          </DialogDescription>
        </DialogHeader>
        <form id="reopen-form" noValidate onSubmit={form.handleSubmit((v) => onSubmit(v.reason))}>
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="reopen-reason">Why are you reopening it?</FieldLabel>
            <Textarea id="reopen-reason" rows={3} maxLength={500} placeholder="For example: tapped Finish by accident, the cleaner is still on site." aria-invalid={Boolean(error)} {...form.register("reason")} />
            <FieldDescription>At least 3 characters.</FieldDescription>
            <FieldError errors={[error]} />
          </Field>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close} disabled={pending}>
            Keep it finished
          </Button>
          <Button type="submit" form="reopen-form" disabled={pending}>
            {pending ? "Reopening…" : "Reopen the job"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
