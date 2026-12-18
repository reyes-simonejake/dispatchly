import { INVOICE_VOID_REASON_MAX, INVOICE_VOID_REASON_MIN, type InvoiceDetail } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useInvoiceMutations } from "./use-invoice-mutations";

const Form = z.object({
  reason: z
    .string()
    .trim()
    .min(INVOICE_VOID_REASON_MIN, `Say why in at least ${INVOICE_VOID_REASON_MIN} characters.`)
    .max(INVOICE_VOID_REASON_MAX, `Keep the reason under ${INVOICE_VOID_REASON_MAX} characters.`),
});
type Form = z.infer<typeof Form>;

/** Voiding is final, so it asks for a reason that stays on the record. */
export function VoidDialog({ invoice, open, onOpenChange }: { invoice: InvoiceDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { voidIt } = useInvoiceMutations();
  const form = useForm<Form>({ resolver: zodResolver(Form), defaultValues: { reason: "" } });
  const { errors } = form.formState;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) form.reset();
      }}
    >
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Void {invoice.number}?</DialogTitle>
          <DialogDescription>Voiding cancels this invoice for good. It stays on record with your reason. You can then make a new invoice for the job.</DialogDescription>
        </DialogHeader>
        <form id="void-invoice-form" noValidate onSubmit={form.handleSubmit((v) => voidIt.mutate({ invoice, reason: v.reason }, { onSettled: () => onOpenChange(false) }))}>
          <Field data-invalid={Boolean(errors.reason)}>
            <FieldLabel htmlFor="void-reason">Why is it being voided?</FieldLabel>
            <Textarea id="void-reason" rows={3} maxLength={INVOICE_VOID_REASON_MAX + 50} autoComplete="off" aria-invalid={Boolean(errors.reason)} aria-describedby="void-reason-help" {...form.register("reason")} />
            <FieldDescription id="void-reason-help">{INVOICE_VOID_REASON_MIN} to {INVOICE_VOID_REASON_MAX} characters. For example: the customer changed the date, or a price was wrong.</FieldDescription>
            <FieldError errors={[errors.reason]} />
          </Field>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Keep the invoice
          </Button>
          <Button type="submit" form="void-invoice-form" variant="destructive" disabled={voidIt.isPending}>
            {voidIt.isPending ? "Voiding…" : "Void invoice"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
