import { type PaymentListItem, RefundInput } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { Clock } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/lib/format";
import { attempts } from "@/lib/money-attempts";
import { hasMisplacedComma, isTooLargePesos, parsePesos, pesosForInput } from "@/lib/money-input";
import { METHOD_LABEL, paymentProblem, refundLeft } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { useReturnFocus } from "@/lib/use-return-focus";
import { usePaymentMutations, useSending } from "./use-payment-mutations";

/** `againMinor`: an earlier try with no answer. Sending exactly that again is allowed even if it has gone through since. */
const schemaFor = (leftMinor: number, againMinor: number | null) =>
  z.object({
    amount: z.string().superRefine((text, ctx) => {
      const minor = parsePesos(text);
      if (isTooLargePesos(text)) ctx.addIssue({ code: "custom", message: `You can refund at most ${formatMoney(leftMinor)}.` });
      else if (hasMisplacedComma(text)) ctx.addIssue({ code: "custom", message: "Check the commas. Write it like 1,500.50." });
      else if (minor === null || minor < 1) ctx.addIssue({ code: "custom", message: "Enter an amount above zero." });
      else if (minor > leftMinor && minor !== againMinor) ctx.addIssue({ code: "custom", message: `You can refund at most ${formatMoney(leftMinor)}.` });
    }),
    reason: RefundInput.shape.reason,
  });
type Form = z.input<ReturnType<typeof schemaFor>>;
const BUSY = "aria-disabled:cursor-default aria-disabled:opacity-50";

export function RefundDialog({ payment, onClose }: { payment: PaymentListItem | null; onClose: () => void }) {
  const returnFocus = useReturnFocus(payment !== null);
  // While it is being sent there is no calling it off, so the dialog does not pretend there is: button, Escape, outside.
  const sending = useSending("refund", payment?.id ?? "");
  return (
    <Dialog open={payment !== null} onOpenChange={(open) => !open && !sending.check() && onClose()}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" {...returnFocus}>
        {payment ? <RefundForm key={payment.id} payment={payment} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RefundForm({ payment, onClose }: { payment: PaymentListItem; onClose: () => void }) {
  const { refund, reread } = usePaymentMutations();
  const { persona } = useSession();
  const sending = useSending("refund", payment.id).now;
  const scope = `${persona.id}:refund:${payment.id}`;
  // Read once, when the dialog opens: an earlier try on this payment that was never answered.
  const [before] = useState(() => attempts.unsure<Form>(scope));
  const [warning, setWarning] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const again = attempts.unsure<Form>(scope);
  const againMinor = again ? parsePesos(again.draft.amount) : null;
  const left = refundLeft(payment);
  const form = useForm<Form, unknown, z.output<ReturnType<typeof schemaFor>>>({
    resolver: zodResolver(schemaFor(left, againMinor)),
    // Filled in as it was, so trying again is the same request and cannot refund twice.
    defaultValues: before?.draft ?? { amount: pesosForInput(left), reason: "" },
  });
  const { errors } = form.formState;
  const card = payment.method === "CARD";
  const answer = refund.data;
  const showForm = left > 0 || Boolean(again);
  const busy = sending || checking;

  const submit = form.handleSubmit(async (v) => {
    if (busy) return;
    const input = RefundInput.parse({ amountMinor: parsePesos(v.amount), reason: v.reason });
    const fingerprint = JSON.stringify(input);
    const earlier = attempts.mustWarn<Form>(scope, fingerprint);
    if (earlier) {
      // Not sent yet: they are told first, with the list read again so they can look.
      setChecking(true);
      refund.reset();
      const read = await reread();
      if (read) attempts.told(scope, fingerprint);
      setChecking(false);
      const what = `Your earlier try to refund ${formatMoney(parsePesos(earlier.draft.amount) ?? 0)} may have gone through.`;
      setWarning(read ? `${what} We’ve read the list again. Check this payment, then press Refund again only if this is a separate refund.` : `${what} We couldn’t read the list again, so nothing was sent. Check your connection and try again.`);
      return;
    }
    setWarning(null);
    refund.mutate({ target: payment.id, scope, input, key: attempts.keyFor(scope, fingerprint, v) });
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
          <Button autoFocus onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </>
    );
  }

  const problem =
    warning ??
    (refund.isError
      ? paymentProblem(refund.error, "refund")
      : answer
        ? "The card company refused the refund. Nothing was refunded."
        : again && !busy
          ? "We don’t know if your last try went through. Sending these same details again is safe: it will not be refunded twice."
          : null);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Refund a payment</DialogTitle>
        <DialogDescription>
          {METHOD_LABEL[payment.method]} payment of {formatMoney(payment.amountMinor)} from <span className="break-words [overflow-wrap:anywhere]">{payment.customerName}</span>.{" "}
          {card ? "The money goes back to their card once the bank confirms it." : "This records that you gave the money back by hand."}
        </DialogDescription>
      </DialogHeader>
      {!showForm ? (
        <p className="text-sm">
          {payment.pendingDisputeMinor > 0 ? "The customer disputed this payment with their bank, so it can’t be refunded now." : "There is nothing left to refund on this payment."}
        </p>
      ) : (
        <form id="refund-form" noValidate onSubmit={submit}>
          <FieldGroup className="gap-4">
            <Field data-invalid={Boolean(errors.amount)}>
              <FieldLabel htmlFor="refund-amount">Amount to refund (₱)</FieldLabel>
              <Input id="refund-amount" readOnly={busy} inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(errors.amount)} aria-describedby="refund-amount-help" {...form.register("amount")} />
              <FieldDescription id="refund-amount-help">
                {left > 0 ? `Up to ${formatMoney(left)}.` : "There is nothing left to refund now; your earlier try may be why."}{payment.pendingRefundMinor > 0 ? ` ${formatMoney(payment.pendingRefundMinor)} more is already waiting for the bank.` : ""}
                {payment.pendingDisputeMinor > 0 ? ` The customer disputed ${formatMoney(payment.pendingDisputeMinor)} with their bank, so that part can’t be refunded.` : ""}
              </FieldDescription>
              <FieldError errors={[errors.amount]} />
            </Field>
            <Field data-invalid={Boolean(errors.reason)}>
              <FieldLabel htmlFor="refund-reason">Why is it being refunded?</FieldLabel>
              <Textarea id="refund-reason" readOnly={busy} rows={3} maxLength={550} autoComplete="off" aria-invalid={Boolean(errors.reason)} aria-describedby="refund-reason-help" {...form.register("reason")} />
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
      {sending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Sending the refund. This stays open until we hear back.
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" aria-disabled={busy} className={BUSY} onClick={() => !busy && onClose()}>
          Keep the payment
        </Button>
        {showForm ? (
          // `aria-disabled`, not `disabled`: a disabled button would drop keyboard focus while it waits.
          <Button type="submit" form="refund-form" variant="destructive" aria-disabled={busy} className={BUSY}>
            {sending ? "Sending…" : checking ? "Checking…" : "Refund"}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
