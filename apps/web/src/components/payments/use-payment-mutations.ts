import type { Invoice, RecordCashPaymentInput, RefundInput } from "@dispatchly/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import { p4b } from "@/api/phase4b";
import { formatMoney } from "@/lib/format";
import { attempts, isUnknownOutcome } from "@/lib/money-attempts";
import { invalidate } from "@/lib/optimistic";
import { paymentProblem } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { useOnScreen } from "@/lib/use-on-screen";
import { useInFlight } from "@/lib/use-in-flight";

export type MoneyKind = "link" | "cancel" | "record" | "refund";

/** Whether a request of this kind for this record is still on its way, whoever started it. */
export function useSending(kind: MoneyKind, target: string) {
  return useInFlight({ mutationKey: ["money", kind], predicate: (m) => (m.state.variables as { target?: string } | undefined)?.target === target });
}

/** Why it failed, said out loud when the form that would have shown it is gone. */
const UNHEARD = { duration: 15_000 };

/**
 * Changes to money. Nothing is optimistic: the screen shows what the server answered and then reads it again.
 * Errors stay next to the thing that failed (the caller shows `error`); if that has left the screen, they are toasts.
 * The handlers here (not at the call) still run after the caller unmounts, so no outcome goes unsaid.
 */
export function usePaymentMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const onScreen = useOnScreen();
  const settle = () => void invalidate(queryClient, persona.id, "invoices", "payments", "reconciliation", "jobs", "dashboard", "notifications");
  /** Reads the money screens again and says whether that worked. */
  const reread = useCallback(async () => {
    try {
      await Promise.all(["invoices", "payments"].map((e) => queryClient.refetchQueries({ queryKey: [persona.id, e], type: "active" }, { throwOnError: true })));
      return navigator.onLine;
    } catch {
      return false;
    }
  }, [queryClient, persona.id]);

  // `networkMode: "always"`: offline fails at once, instead of waiting and sending the money later by itself.
  const payLink = useMutation({
    mutationKey: ["money", "link"],
    networkMode: "always",
    mutationFn: ({ target, key }: { target: string; scope: string; key: string; number: string }) => p4b.payLink(target, key),
    onSuccess: (_link, { scope, number }) => {
      attempts.done(scope);
      if (!onScreen.current) toast.success(`Pay link ready for ${number}`, { description: "Open the invoice to copy it." });
    },
    onError: (e, { scope, key }) => {
      attempts.failed(scope, key, isUnknownOutcome(e));
      if (!onScreen.current) toast.error(paymentProblem(e, "link"), UNHEARD);
    },
    onSettled: settle,
  });

  const cancelLink = useMutation({
    mutationKey: ["money", "cancel"],
    networkMode: "always",
    mutationFn: ({ paymentId }: { paymentId: string }) => p4b.cancelLink(paymentId),
    onSuccess: () => toast.success("Link cancelled", { description: "It can’t be paid any more. You can make a new one." }),
    onError: (e) => toast.error(paymentProblem(e, "cancel")),
    onSettled: settle,
  });

  const record = useMutation({
    mutationKey: ["money", "record"],
    networkMode: "always",
    mutationFn: ({ invoice, input, key }: { target: string; scope: string; invoice: Pick<Invoice, "id" | "number">; input: RecordCashPaymentInput; key: string }) => p4b.record(invoice.id, input, key),
    onSuccess: (payment, { scope, invoice }) => {
      attempts.done(scope);
      toast.success(`${formatMoney(payment.amountMinor)} recorded on ${invoice.number}`);
    },
    onError: (e, { scope, key }) => {
      attempts.failed(scope, key, isUnknownOutcome(e));
      if (!onScreen.current) toast.error(paymentProblem(e, "record"), UNHEARD);
    },
    onSettled: settle,
  });

  const refund = useMutation({
    mutationKey: ["money", "refund"],
    networkMode: "always",
    mutationFn: ({ target, input, key }: { target: string; scope: string; input: RefundInput; key: string }) => p4b.refund(target, input, key),
    onSuccess: (answer, { scope }) => {
      attempts.done(scope);
      if (onScreen.current) return;
      if (answer.status === "FAILED") toast.error("The card company refused the refund. Nothing was refunded.", UNHEARD);
      else if (answer.status === "PENDING") toast.success(`Refund of ${formatMoney(answer.amountMinor)} is waiting for the bank`, UNHEARD);
      else toast.success(`Refund of ${formatMoney(answer.amountMinor)} recorded as given back`, UNHEARD);
    },
    onError: (e, { scope, key }) => {
      attempts.failed(scope, key, isUnknownOutcome(e));
      if (!onScreen.current) toast.error(paymentProblem(e, "refund"), UNHEARD);
    },
    onSettled: settle,
  });

  return { payLink, cancelLink, record, refund, reread };
}
