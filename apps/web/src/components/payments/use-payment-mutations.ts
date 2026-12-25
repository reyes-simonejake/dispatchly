import type { Invoice, RecordCashPaymentInput, RefundInput } from "@dispatchly/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { p4b } from "@/api/phase4b";
import { formatMoney } from "@/lib/format";
import { invalidate } from "@/lib/optimistic";
import { paymentProblem } from "@/lib/payment-words";
import { useSession } from "@/lib/session";

/**
 * Changes to money. Nothing is optimistic: the screen shows what the server answered and then reads it again.
 * Errors stay next to the thing that failed (the caller shows `error`), so only successes raise a toast.
 */
export function usePaymentMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const settle = () => void invalidate(queryClient, persona.id, "invoices", "payments", "reconciliation", "jobs", "dashboard", "notifications");

  const payLink = useMutation({
    mutationFn: ({ invoiceId, key }: { invoiceId: string; key: string }) => p4b.payLink(invoiceId, key),
    onSettled: settle,
  });

  const cancelLink = useMutation({
    mutationFn: ({ paymentId }: { paymentId: string }) => p4b.cancelLink(paymentId),
    onSuccess: () => toast.success("Link cancelled", { description: "It can’t be paid any more. You can make a new one." }),
    onError: (e) => toast.error(paymentProblem(e, "cancel")),
    onSettled: settle,
  });

  const record = useMutation({
    mutationFn: ({ invoice, input, key }: { invoice: Pick<Invoice, "id" | "number">; input: RecordCashPaymentInput; key: string }) => p4b.record(invoice.id, input, key),
    onSuccess: (payment, { invoice }) => toast.success(`${formatMoney(payment.amountMinor)} recorded on ${invoice.number}`),
    onSettled: settle,
  });

  const refund = useMutation({
    mutationFn: ({ paymentId, input, key }: { paymentId: string; input: RefundInput; key: string }) => p4b.refund(paymentId, input, key),
    onSettled: settle,
  });

  return { payLink, cancelLink, record, refund };
}
