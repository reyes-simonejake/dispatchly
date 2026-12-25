import { type PaymentListItem, RefundInput } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { Clock } from "lucide-react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useActionKeys } from "@/lib/action-keys";
import { formatMoney } from "@/lib/format";
import { isTooLargePesos, parsePesos, pesosForInput } from "@/lib/money-input";
import { METHOD_LABEL, paymentProblem, refundLeft } from "@/lib/payment-words";
import { useReturnFocus } from "@/lib/use-return-focus";
import { usePaymentMutations } from "./use-payment-mutations";

const schemaFor = (leftMinor: number) =>
  z.object({
    amount: z.string().superRefine((text, ctx) => {
      const minor = parsePesos(text);
      if (isTooLargePesos(text)) ctx.addIssue({ code: "custom", message: `You can refund at most ${formatMoney(leftMinor)}.` });
      else if (minor === null || minor < 1) ctx.addIssue({ code: "custom", message: "Enter an amount above zero." });
      else if (minor > leftMinor) ctx.addIssue({ code: "custom", message: `You can refund at most ${formatMoney(leftMinor)}.` });
    }),
    reason: RefundInput.shape.reason,
  });
type Form = z.input<ReturnType<typeof schemaFor>>;

export function RefundDialog({ payment, onClose }: { payment: PaymentListItem | null; onClose: () => void }) {
  const returnFocus = useReturnFocus(payment !== null);
  return (
    <Dialog open={payment !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" {...returnFocus}>
        {payment ? <RefundForm key={payment.id} payment={payment} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RefundForm({ payment, onClose }: { payment: PaymentListItem; onClose: () => void }) {
  const { refund } = usePaymentMutations();
  const keys = useActionKeys();
  const left = refundLeft(payment);
  const form = useForm<Form, unknown, z.output<ReturnType<typeof schemaFor>>>({
    resolver: zodResolver(schemaFor(left)),
    defaultValues: { amount: pesosForInput(left), reason: "" },
  });
  const { errors } = form.formState;
  const card = payment.method === "CARD";
  const answer = refund.data;

  const submit = form.handleSubmit((v) => {
    const input = RefundInput.parse({ amountMinor: parsePesos(v.amount), reason: v.reason });
    refund.mutate(
      { paymentId: payment.id, input, key: keys.keyFor(JSON.stringify(input)) },
      { onSuccess: () => keys.finish() },
    );
  });

  // A card refund that is only PENDING is not done, and is never shown as done.
  if (answer && answer.status !== "FAILED") {
    const waitingForBank = answer.status === "PENDING";
    return (
      <>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {waitingForBank ? <Clock aria-hidden className="size-4 shrink-0" /> : null}
            {waitingForBank ? "Waiting for the bank" : "Refund recorded"}
          </DialogTitle>
          <DialogDescription role="status">
            {waitingForBank
              ? `${formatMoney(answer.amountMinor)} to ${payment.customerName} has been asked for, but the bank has not confirmed it yet. The payment changes here once it does.`
              : `${formatMoney(answer.amountMinor)} is recorded as given back to ${payment.customerName}. Hand it over yourself if you have not.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </>
    );
  }

  const problem = refund.isError ? paymentProblem(refund.error, "refund") : answer ? "The card company refused the refund. Nothing was refunded." : null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Refund a payment</DialogTitle>
        <DialogDescription>
          {METHOD_LABEL[payment.method]} payment of {formatMoney(payment.amountMinor)} from <span className="break-words [overflow-wrap:anywhere]">{payment.customerName}</span>.{" "}
          {card ? "The money goes back to their card once the bank confirms it." : "This records that you gave the money back by hand."}
        </DialogDescription>
      </DialogHeader>
      {left === 0 ? (
        <p className="text-sm">
          {payment.pendingDisputeMinor > 0 ? "The customer disputed this payment with their bank, so it can’t be refunded now." : "There is nothing left to refund on this payment."}
        </p>
      ) : (
        <form id="refund-form" noValidate onSubmit={submit}>
          <FieldGroup className="gap-4">
            <Field data-invalid={Boolean(errors.amount)}>
              <FieldLabel htmlFor="refund-amount">Amount to refund (₱)</FieldLabel>
              <Input id="refund-amount" inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(errors.amount)} aria-describedby="refund-amount-help" {...form.register("amount")} />
              <FieldDescription id="refund-amount-help">
                Up to {formatMoney(left)}.{payment.pendingRefundMinor > 0 ? ` ${formatMoney(payment.pendingRefundMinor)} more is already waiting for the bank.` : ""}
                {payment.pendingDisputeMinor > 0 ? ` The customer disputed ${formatMoney(payment.pendingDisputeMinor)} with their bank, so that part can’t be refunded.` : ""}
              </FieldDescription>
              <FieldError errors={[errors.amount]} />
            </Field>
            <Field data-invalid={Boolean(errors.reason)}>
              <FieldLabel htmlFor="refund-reason">Why is it being refunded?</FieldLabel>
              <Textarea id="refund-reason" rows={3} maxLength={550} autoComplete="off" aria-invalid={Boolean(errors.reason)} aria-describedby="refund-reason-help" {...form.register("reason")} />
              <FieldDescription id="refund-reason-help">3 to 500 characters. It stays on the record.</FieldDescription>
              <FieldError errors={[errors.reason]} />
            </Field>
          </FieldGroup>
        </form>
      )}
      {problem ? (
        <p role="alert" className="rounded-lg bg-muted p-3 text-sm font-medium">
          {problem}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Keep the payment
        </Button>
        {left > 0 ? (
          <Button type="submit" form="refund-form" variant="destructive" disabled={refund.isPending}>
            {refund.isPending ? "Sending…" : "Refund"}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
