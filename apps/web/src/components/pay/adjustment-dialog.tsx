import { PayAdjustmentInput, type PayStatementDetail } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { Minus, Plus } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { hasMisplacedComma, parsePesos } from "@/lib/money-input";
import { useSession } from "@/lib/session";
import { useReturnFocus } from "@/lib/use-return-focus";
import { usePayMutations } from "./use-pay-mutations";

const Form = z.object({
  direction: z.enum(["add", "take"]),
  amount: z.string().superRefine((text, ctx) => {
    if (hasMisplacedComma(text)) ctx.addIssue({ code: "custom", message: "Check the commas. Write it like 1,500.50." });
    else if (!((parsePesos(text) ?? 0) > 0)) ctx.addIssue({ code: "custom", message: "Enter an amount above zero." });
  }),
  reason: PayAdjustmentInput.shape.reason,
});
type Form = z.input<typeof Form>;

export function AdjustmentDialog({ statement, open, onClose }: { statement: PayStatementDetail; open: boolean; onClose: () => void }) {
  const returnFocus = useReturnFocus(open);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" {...returnFocus}>
        {open ? <AdjustmentForm statement={statement} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AdjustmentForm({ statement, onClose }: { statement: PayStatementDetail; onClose: () => void }) {
  const { persona } = useSession();
  const { addAdjustment } = usePayMutations();
  const form = useForm<Form>({ resolver: zodResolver(Form), defaultValues: { direction: "add", amount: "", reason: "" } });
  const { errors } = form.formState;
  const submit = form.handleSubmit((v) => {
    if (addAdjustment.isPending) return;
    // The resolver has checked the text; the amount is read from the digits, never with floating point.
    const minor = parsePesos(v.amount) as number;
    const input = PayAdjustmentInput.parse({ amountMinor: v.direction === "take" ? -minor : minor, reason: v.reason });
    addAdjustment.mutate({ statementId: statement.id, input, scope: `${persona.id}:adjust:${statement.id}` }, { onSuccess: onClose });
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>Adjust {statement.userName}’s pay</DialogTitle>
        <DialogDescription>For anything the jobs don’t cover, like money they spent for you or an advance they already had. It shows on their pay slip.</DialogDescription>
      </DialogHeader>
      <form id="adjust-form" noValidate onSubmit={submit}>
        <FieldGroup className="gap-4">
          <Controller
            control={form.control}
            name="direction"
            render={({ field }) => (
              <ToggleGroup type="single" spacing={1} variant="outline" value={field.value} onValueChange={(v) => v && field.onChange(v)} aria-label="Add or take off" className="w-full">
                <ToggleGroupItem value="add" className="h-10 flex-1 rounded-full data-[state=on]:bg-ink data-[state=on]:text-ink-foreground pointer-coarse:h-11">
                  <Plus aria-hidden />
                  Add to pay
                </ToggleGroupItem>
                <ToggleGroupItem value="take" className="h-10 flex-1 rounded-full data-[state=on]:bg-ink data-[state=on]:text-ink-foreground pointer-coarse:h-11">
                  <Minus aria-hidden />
                  Take off pay
                </ToggleGroupItem>
              </ToggleGroup>
            )}
          />
          <Field data-invalid={Boolean(errors.amount)}>
            <FieldLabel htmlFor="adjust-amount">Amount (₱)</FieldLabel>
            <Input id="adjust-amount" inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(errors.amount)} {...form.register("amount")} />
            <FieldError errors={[errors.amount]} />
          </Field>
          <Field data-invalid={Boolean(errors.reason)}>
            <FieldLabel htmlFor="adjust-reason">What is it for?</FieldLabel>
            <Textarea id="adjust-reason" rows={3} maxLength={500} aria-invalid={Boolean(errors.reason)} aria-describedby="adjust-reason-help" {...form.register("reason")} />
            <FieldDescription id="adjust-reason-help">{statement.userName} can read this.</FieldDescription>
            <FieldError errors={[errors.reason]} />
          </Field>
        </FieldGroup>
      </form>
      {addAdjustment.isError ? (
        <p role="alert" className="rounded-lg bg-muted p-3 text-sm font-medium">
          {addAdjustment.error.message}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" form="adjust-form" aria-disabled={addAdjustment.isPending} className="aria-disabled:opacity-50">
          {addAdjustment.isPending ? "Saving…" : "Save adjustment"}
        </Button>
      </DialogFooter>
    </>
  );
}
