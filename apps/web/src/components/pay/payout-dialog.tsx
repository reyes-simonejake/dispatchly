import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { hasMisplacedComma, parsePesos, pesosForInput } from "@/lib/money-input";
import { useReturnFocus } from "@/lib/use-return-focus";
import { usePayMutations } from "./use-pay-mutations";

export interface PayoutTarget {
  jobId: string;
  jobReference: string;
  userId: string;
  userName: string;
  payoutMinor: number | null;
}

const Form = z.object({
  amount: z.string().superRefine((text, ctx) => {
    if (hasMisplacedComma(text)) ctx.addIssue({ code: "custom", message: "Check the commas. Write it like 1,500.50." });
    else if (parsePesos(text) === null) ctx.addIssue({ code: "custom", message: "Enter the amount in pesos." });
  }),
});
type Form = z.infer<typeof Form>;

/** What a partner team was promised for one job. */
export function PayoutDialog({ target, onClose }: { target: PayoutTarget | null; onClose: () => void }) {
  const returnFocus = useReturnFocus(target !== null);
  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent showCloseButton={false} className="sm:max-w-md" {...returnFocus}>
        {target ? <PayoutForm key={`${target.jobId}|${target.userId}`} target={target} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function PayoutForm({ target, onClose }: { target: PayoutTarget; onClose: () => void }) {
  const { setPayout } = usePayMutations();
  const form = useForm<Form>({ resolver: zodResolver(Form), defaultValues: { amount: target.payoutMinor === null ? "" : pesosForInput(target.payoutMinor) } });
  const { errors } = form.formState;
  const save = (payoutMinor: number | null) => {
    if (!setPayout.isPending) setPayout.mutate({ jobId: target.jobId, userId: target.userId, payoutMinor }, { onSuccess: onClose });
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Amount for {target.jobReference}</DialogTitle>
        <DialogDescription>What you agreed to pay {target.userName} for this job. It goes on their next pay run.</DialogDescription>
      </DialogHeader>
      <form id="payout-form" noValidate onSubmit={form.handleSubmit((v) => save(parsePesos(v.amount)))}>
        <Field data-invalid={Boolean(errors.amount)}>
          <FieldLabel htmlFor="payout-amount">Agreed amount (₱)</FieldLabel>
          <Input id="payout-amount" inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(errors.amount)} aria-describedby="payout-help" {...form.register("amount")} />
          <FieldDescription id="payout-help">Or use the standard rate per job saved for them. If they have none, their pay waits until an amount is set.</FieldDescription>
          <FieldError errors={[errors.amount]} />
        </Field>
      </form>
      {setPayout.isError ? (
        <p role="alert" className="rounded-lg bg-muted p-3 text-sm font-medium">
          {setPayout.error.message}
        </p>
      ) : null}
      <DialogFooter className="sm:justify-between">
        <Button variant="ghost" onClick={() => save(null)}>
          Use standard rate
        </Button>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="payout-form" aria-disabled={setPayout.isPending} className="aria-disabled:opacity-50">
            {setPayout.isPending ? "Saving…" : "Save amount"}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}
