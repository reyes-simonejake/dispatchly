import { type InvoiceDetail, RecordCashPaymentInput } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useActionKeys } from "@/lib/action-keys";
import { formatMoney } from "@/lib/format";
import { isTooLargePesos, localDateTime, parsePesos, pesosForInput } from "@/lib/money-input";
import { METHOD_LABEL, paymentProblem } from "@/lib/payment-words";
import { useReturnFocus } from "@/lib/use-return-focus";
import { usePaymentMutations } from "./use-payment-mutations";

const schemaFor = (dueMinor: number) =>
  z.object({
    amount: z.string().superRefine((text, ctx) => {
      const minor = parsePesos(text);
      if (isTooLargePesos(text)) ctx.addIssue({ code: "custom", message: `That is more than the ${formatMoney(dueMinor)} still to pay.` });
      else if (minor === null || minor < 1) ctx.addIssue({ code: "custom", message: "Enter an amount above zero, like 1500.50." });
      else if (minor > dueMinor) ctx.addIssue({ code: "custom", message: `That is more than the ${formatMoney(dueMinor)} still to pay.` });
    }),
    method: RecordCashPaymentInput.shape.method,
    received: z
      .string()
      .min(1, "Say when the money arrived.")
      .refine((v) => !v || Date.parse(v) <= Date.now() + 60_000, "This cannot be in the future."),
    reference: z.string().trim().max(100, "Keep the reference under 100 characters."),
  });
type Form = z.infer<ReturnType<typeof schemaFor>>;

/** Cash, a bank transfer or anything else taken outside the card page. Part payments are fine; more than is owed is not. */
export function RecordPaymentDialog({ invoice, open, onOpenChange }: { invoice: InvoiceDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const returnFocus = useReturnFocus(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" {...returnFocus}>
        {/* Mounted only while open, so it starts fresh each time: today's figure, now as the time, a new key. */}
        {open ? <RecordForm invoice={invoice} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RecordForm({ invoice, onDone }: { invoice: InvoiceDetail; onDone: () => void }) {
  const { record } = usePaymentMutations();
  const keys = useActionKeys();
  const [due] = useState(invoice.amountDueMinor);
  const [openedAt] = useState(() => localDateTime(new Date()));
  const form = useForm<Form>({
    resolver: zodResolver(schemaFor(due)),
    defaultValues: { amount: pesosForInput(due), method: "CASH", received: openedAt, reference: "" },
  });
  const { errors } = form.formState;

  const submit = form.handleSubmit((v) => {
    const input = RecordCashPaymentInput.parse({
      amountMinor: parsePesos(v.amount),
      method: v.method,
      receivedAt: new Date(v.received).toISOString(),
      ...(v.reference ? { reference: v.reference } : {}),
    });
    record.mutate(
      { invoice, input, key: keys.keyFor(JSON.stringify(input)) },
      {
        onSuccess: () => {
          keys.finish();
          onDone();
        },
      },
    );
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>Record a payment</DialogTitle>
        <DialogDescription>
          Money you already have for {invoice.number}. {formatMoney(invoice.amountDueMinor)} is still to pay.
        </DialogDescription>
      </DialogHeader>
      <form id="record-payment-form" noValidate onSubmit={submit}>
        <FieldGroup className="gap-4">
          <Field data-invalid={Boolean(errors.amount)}>
            <FieldLabel htmlFor="pay-amount">Amount (₱)</FieldLabel>
            <Input id="pay-amount" inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(errors.amount)} aria-describedby="pay-amount-help" {...form.register("amount")} />
            <FieldDescription id="pay-amount-help">You can record part of it now and the rest later.</FieldDescription>
            <FieldError errors={[errors.amount]} />
          </Field>
          <SelectField control={form.control} name="method" label="How was it paid?" placeholder="Choose one" error={errors.method} options={RecordCashPaymentInput.shape.method.options.map((m) => ({ value: m, label: METHOD_LABEL[m] }))} />
          <Field data-invalid={Boolean(errors.received)}>
            <FieldLabel htmlFor="pay-received">When did it arrive?</FieldLabel>
            <Input id="pay-received" type="datetime-local" max={openedAt} aria-invalid={Boolean(errors.received)} {...form.register("received")} />
            <FieldError errors={[errors.received]} />
          </Field>
          <Field data-invalid={Boolean(errors.reference)}>
            <FieldLabel htmlFor="pay-reference">Receipt or bank reference (optional)</FieldLabel>
            <Input id="pay-reference" autoComplete="off" maxLength={120} aria-invalid={Boolean(errors.reference)} {...form.register("reference")} />
            <FieldError errors={[errors.reference]} />
          </Field>
        </FieldGroup>
      </form>
      {record.isError ? (
        <p role="alert" className="rounded-lg bg-muted p-3 text-sm font-medium">
          {paymentProblem(record.error, "record")}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" form="record-payment-form" disabled={record.isPending}>
          {record.isPending ? "Recording…" : "Record payment"}
        </Button>
      </DialogFooter>
    </>
  );
}
