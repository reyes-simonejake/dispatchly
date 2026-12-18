import type { CreateInvoiceFromJobInput, InvoiceDetail } from "@dispatchly/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { p4 } from "@/api/phase4";
import { queries } from "@/api/queries";
import { invoiceProblem } from "@/lib/invoice-errors";
import { invalidate } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

/**
 * Invoice changes. Nothing is optimistic: an invoice is a legal record, so the screen shows what the server answered.
 * Totals are never worked out here; they come back in the response.
 */
export function useInvoiceMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const settle = () => invalidate(queryClient, persona.id, "invoices", "jobs", "dashboard", "notifications");
  const keep = (invoice: InvoiceDetail) => queryClient.setQueryData(queries.invoice(persona.id, invoice.id).queryKey, invoice);
  /** A refused move usually means someone else changed it: say so, then show the invoice as it is now. */
  const onProblem = (id?: string) => (e: Error) => {
    toast.error(invoiceProblem(e));
    if (id) void queryClient.invalidateQueries({ queryKey: queries.invoice(persona.id, id).queryKey });
  };

  const create = useMutation({
    mutationFn: (input: CreateInvoiceFromJobInput) => p4.invoices.create(input),
    onSuccess: keep,
    onSettled: settle,
  });

  const send = useMutation({
    mutationFn: ({ invoice, dueInDays }: { invoice: Pick<InvoiceDetail, "id" | "number" | "customerName">; dueInDays: number }) => p4.invoices.send(invoice.id, { dueInDays }),
    onSuccess: (sent, { invoice }) => {
      keep(sent);
      // Nothing is emailed yet: say what happened, not what we wish had.
      toast.success(`${invoice.number} marked as sent`, { description: `It is now locked. Send ${invoice.customerName} the printed or saved copy yourself.` });
    },
    onError: (e, { invoice }) => onProblem(invoice.id)(e),
    onSettled: settle,
  });

  const voidIt = useMutation({
    mutationFn: ({ invoice, reason }: { invoice: Pick<InvoiceDetail, "id" | "number">; reason: string }) => p4.invoices.void(invoice.id, { reason }),
    onSuccess: (voided, { invoice }) => {
      keep(voided);
      toast.success(`${invoice.number} voided`, { description: "It stays on record with your reason. You can make a new invoice for the job." });
    },
    onError: (e, { invoice }) => onProblem(invoice.id)(e),
    onSettled: settle,
  });

  return { create, send, voidIt };
}
