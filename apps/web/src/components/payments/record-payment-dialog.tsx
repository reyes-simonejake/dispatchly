import { type InvoiceDetail, RecordCashPaymentInput } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { ApiError } from "@/api/client";
import { SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatMoney } from "@/lib/format";
import { attempts } from "@/lib/money-attempts";
import { earliestReceived, hasMisplacedComma, isReceivedTooOld, isTooLargePesos, localDateTime, parsePesos, pesosForInput } from "@/lib/money-input";
import { METHOD_LABEL, paymentProblem } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { useReturnFocus } from "@/lib/use-return-focus";
import { usePaymentMutations, useSending } from "./use-payment-mutations";

/** `againMinor`: an earlier try with no answer. Sending exactly that again is allowed even if it has gone through since. */
const schemaFor = (dueMinor: number, againMinor: number | null) =>
  z.object({
    amount: z.string().superRefine((text, ctx) => {
      const minor = parsePesos(text);
      if (isTooLargePesos(text)) ctx.addIssue({ code: "custom", message: `That is more than the ${formatMoney(dueMinor)} still to pay.` });
      else if (hasMisplacedComma(text)) ctx.addIssue({ code: "custom", message: "Check the commas. Write it like 1,500.50." });
      else if (minor === null || minor < 1) ctx.addIssue({ code: "custom", message: "Enter an amount above zero, like 1500.50." });
      else if (minor > dueMinor && minor !== againMinor) ctx.addIssue({ code: "custom", message: `That is more than the ${formatMoney(dueMinor)} still to pay.` });
    }),
    method: RecordCashPaymentInput.shape.method,
    received: z
      .string()
      .min(1, "Say when the money arrived.")
      .refine((v) => !v || Date.parse(v) <= Date.now() + 60_000, "This cannot be in the future.")
      .refine((v) => !v || !isReceivedTooOld(v, Date.now()), "That is more than a year ago. Check the year."),
    reference: z.string().trim().max(100, "Keep the reference under 100 characters."),
  });
type Form = z.infer<ReturnType<typeof schemaFor>>;

const BUSY = "aria-disabled:cursor-default aria-disabled:opacity-50";

interface Props {
  invoice: InvoiceDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The invoice turned out to have nothing left to pay. The words to leave on the screen. */
  onNotPayable: (message: string) => void;
  /** Where focus goes first when the button that opened this is gone. */
  focusFallback: () => HTMLElement | null;
}

/** Cash, a bank transfer or anything else taken outside the card page. Part payments are fine; more than is owed is not. */
export function RecordPaymentDialog({ invoice, open, onOpenChange, onNotPayable, focusFallback }: Props) {
  const returnFocus = useReturnFocus(open, focusFallback);
  const sending = useSending("record", invoice.id);
  return (
    <Dialog open={open} onOpenChange={(next) => (next || !sending.check()) && onOpenChange(next)}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" {...returnFocus}>
        {/* Mounted only while open, so it starts fresh each time: today's figure, now as the time. */}
        {open ? <RecordForm invoice={invoice} onDone={() => onOpenChange(false)} onNotPayable={onNotPayable} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RecordForm({ invoice, onDone, onNotPayable }: { invoice: InvoiceDetail; onDone: () => void; onNotPayable: (message: string) => void }) {
  const { record, reread } = usePaymentMutations();
  const { persona } = useSession();
  const sending = useSending("record", invoice.id).now;
  const scope = `${persona.id}:record:${invoice.id}`;
  const [due] = useState(invoice.amountDueMinor);
  const [openedAt] = useState(() => Date.now());
  // Read once, when the dialog opens: an earlier try on this invoice that was never answered.
  const [before] = useState(() => attempts.unsure<Form>(scope));
  const [warning, setWarning] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const again = attempts.unsure<Form>(scope);
  const againMinor = again ? parsePesos(again.draft.amount) : null;
  const form = useForm<Form>({
    resolver: zodResolver(schemaFor(due, againMinor)),
    // Filled in as it was, so trying again is the same request and cannot be recorded twice.
    defaultValues: before?.draft ?? { amount: pesosForInput(due), method: "CASH", received: localDateTime(new Date(openedAt)), reference: "" },
  });
  const { errors } = form.formState;
  const busy = sending || checking;

  const submit = form.handleSubmit(async (v) => {
    if (busy) return;
    const input = RecordCashPaymentInput.parse({
      amountMinor: parsePesos(v.amount),
      method: v.method,
      receivedAt: new Date(v.received).toISOString(),
      ...(v.reference ? { reference: v.reference } : {}),
    });
    const fingerprint = JSON.stringify(input);
    const earlier = attempts.mustWarn<Form>(scope, fingerprint);
    if (earlier) {
      // Not sent yet: they are told first, with the invoice and payments read again so they can look.
      setChecking(true);
      record.reset();
      const read = await reread();
      if (read) attempts.told(scope, fingerprint);
      setChecking(false);
      const what = `Your earlier try to record ${formatMoney(parsePesos(earlier.draft.amount) ?? 0)} may have gone through.`;
      setWarning(read ? `${what} We’ve read the invoice again. Check what is still to pay, then press Record payment again only if this is separate money.` : `${what} We couldn’t read the invoice again, so nothing was sent. Check your connection and try again.`);
      return;
    }
    setWarning(null);
    record.mutate(
      { target: invoice.id, scope, invoice, input, key: attempts.keyFor(scope, fingerprint, v) },
      {
        onSuccess: onDone,
        onError: (e) => {
          if (e instanceof ApiError && e.code === "invoice_not_payable") {
            onNotPayable(paymentProblem(e, "record"));
            onDone();
          }
        },
      },
    );
  });
  const problem =
    warning ??
    (record.isError ? paymentProblem(record.error, "record") : again && !busy ? "We don’t know if your last try went through. Sending these same details again is safe: it will not be recorded twice." : null);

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
            <Input id="pay-amount" readOnly={busy} inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(errors.amount)} aria-describedby="pay-amount-help" {...form.register("amount")} />
            <FieldDescription id="pay-amount-help">You can record part of it now and the rest later.</FieldDescription>
            <FieldError errors={[errors.amount]} />
          </Field>
          <SelectField control={form.control} name="method" label="How was it paid?" placeholder="Choose one" error={errors.method} options={RecordCashPaymentInput.shape.method.options.map((m) => ({ value: m, label: METHOD_LABEL[m] }))} />
          <Field data-invalid={Boolean(errors.received)}>
            <FieldLabel htmlFor="pay-received">When did it arrive?</FieldLabel>
            <Input id="pay-received" type="datetime-local" readOnly={busy} min={earliestReceived(openedAt)} max={localDateTime(new Date(openedAt))} aria-invalid={Boolean(errors.received)} {...form.register("received")} />
            <FieldError errors={[errors.received]} />
          </Field>
          <Field data-invalid={Boolean(errors.reference)}>
            <FieldLabel htmlFor="pay-reference">Receipt or bank reference (optional)</FieldLabel>
            <Input id="pay-reference" readOnly={busy} autoComplete="off" maxLength={120} aria-invalid={Boolean(errors.reference)} {...form.register("reference")} />
            <FieldError errors={[errors.reference]} />
          </Field>
        </FieldGroup>
      </form>
      {problem ? (
        <p role="alert" className="rounded-lg bg-muted p-3 text-sm font-medium">
          {problem}
        </p>
      ) : null}
      {sending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Recording. This stays open until we hear back.
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" aria-disabled={busy} className={BUSY} onClick={() => !busy && onDone()}>
          Cancel
        </Button>
        <Button type="submit" form="record-payment-form" aria-disabled={busy} className={BUSY}>
          {sending ? "Recording…" : checking ? "Checking…" : "Record payment"}
        </Button>
      </DialogFooter>
    </>
  );
}
