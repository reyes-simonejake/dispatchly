import { SendInvoiceInput, type InvoiceDetail } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatDay, formatMoney } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { useInvoiceMutations } from "./use-invoice-mutations";

/** Whole days from 0 to 90, typed as text so a person can clear the box; checked with the contract's own rule. */
const Form = z.object({
  dueInDays: z.string().trim().regex(/^\d{1,2}$/, "Enter whole days, from 0 to 90.").refine((v) => SendInvoiceInput.shape.dueInDays.safeParse(Number(v)).success, "Choose 0 to 90 days."),
});
type Form = z.infer<typeof Form>;
const PRESETS: Array<{ days: number; label: string }> = [
  { days: 0, label: "On receipt" },
  { days: 7, label: "7 days" },
  { days: 14, label: "14 days" },
  { days: 30, label: "30 days" },
];

/** Sending locks the invoice, so this says exactly what changes before it does. */
export function SendDialog({ invoice, open, onOpenChange }: { invoice: InvoiceDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { send } = useInvoiceMutations();
  const now = useNow();
  const form = useForm<Form>({ resolver: zodResolver(Form), defaultValues: { dueInDays: "7" } });
  const { errors } = form.formState;
  const days = useWatch({ control: form.control, name: "dueInDays" });
  const valid = /^\d{1,2}$/.test(days.trim()) && Number(days) <= 90;
  const dueOn = valid ? formatDay(new Date(now + Number(days) * 86_400_000).toISOString()) : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send {invoice.number}?</DialogTitle>
          <DialogDescription>
            This marks it as sent to {invoice.customerName} for {formatMoney(invoice.totalMinor)}. Once it is sent, the lines, prices and totals can’t be changed. If something is wrong later, void it and make a new one.
          </DialogDescription>
        </DialogHeader>
        <form
          id="send-invoice-form"
          noValidate
          onSubmit={form.handleSubmit((v) => send.mutate({ invoice, dueInDays: Number(v.dueInDays) }, { onSuccess: () => onOpenChange(false), onError: () => onOpenChange(false) }))}
          className="grid gap-3"
        >
          <div className="flex flex-wrap gap-2" role="group" aria-label="Quick choices for the due date">
            {PRESETS.map((p) => (
              <Button key={p.days} type="button" size="sm" variant={Number(days) === p.days && days.trim() !== "" ? "default" : "outline"} aria-pressed={Number(days) === p.days && days.trim() !== ""} onClick={() => form.setValue("dueInDays", String(p.days), { shouldValidate: true })}>
                {p.label}
              </Button>
            ))}
          </div>
          <Field data-invalid={Boolean(errors.dueInDays)}>
            <FieldLabel htmlFor="send-days">Customer has this many days to pay</FieldLabel>
            <Input id="send-days" inputMode="numeric" autoComplete="off" className="w-28 nums" aria-invalid={Boolean(errors.dueInDays)} aria-describedby="send-days-help" {...form.register("dueInDays")} />
            <FieldDescription id="send-days-help">{dueOn ? (Number(days) === 0 ? "Due on receipt, so it is due today." : `That makes it due on ${dueOn}.`) : "0 means due on receipt. Up to 90 days."}</FieldDescription>
            <FieldError errors={[errors.dueInDays]} />
          </Field>
          <p className="text-xs text-muted-foreground">Nothing is emailed from here. After you send it, print or save the invoice and pass it on yourself.</p>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Keep as draft
          </Button>
          <Button type="submit" form="send-invoice-form" disabled={send.isPending}>
            {send.isPending ? "Sending…" : "Send invoice"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
