import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/api";
import type { Invoice } from "@/api/types";
import { formatMoney } from "@/lib/format";
import { invalidate, patchLists, replaceById, undoToast } from "@/lib/optimistic";
import { useSession } from "@/lib/session";
import { balanceOf, paidOf } from "./shared";

/** Invoice changes. Payments show at once (the summary counts to the new totals) and can be undone. */
export function useInvoiceMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const key = [persona.id, "invoices"];
  const settle = () => invalidate(queryClient, persona.id, "invoices", "notifications", "dashboard");

  const remind = useMutation({
    mutationFn: (ids: string[]) => api.invoices.remind(ids),
    onMutate: async (ids) => {
      const at = new Date().toISOString();
      return { rollback: await patchLists<Invoice>(queryClient, key, (rows) => rows.map((i) => (ids.includes(i.id) && (i.status === "SENT" || i.status === "OVERDUE") ? { ...i, lastReminderAt: at } : i))) };
    },
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (r) =>
      toast.success(`Reminder sent to ${r.updated} ${r.updated === 1 ? "customer" : "customers"}`, {
        description: r.skipped ? `${r.skipped} skipped: they’re already paid or not sent yet.` : undefined,
      }),
    onSettled: settle,
  });

  const send = useMutation({
    mutationFn: (id: string) => api.invoices.send(id),
    onMutate: async (id) => ({ rollback: await patchLists<Invoice>(queryClient, key, replaceById<Invoice>(id, { status: "SENT", issuedAt: new Date().toISOString() })) }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (i) => toast.success(`${i.number} sent to ${i.customerName}`),
    onSettled: settle,
  });

  const pay = useMutation({
    mutationFn: ({ invoice, amountMinor }: { invoice: Invoice; amountMinor: number }) => api.invoices.recordPayment(invoice.id, amountMinor),
    onMutate: async ({ invoice, amountMinor }) => {
      const paid = paidOf(invoice) + amountMinor;
      const full = paid >= invoice.totalMinor;
      return {
        rollback: await patchLists<Invoice>(
          queryClient,
          key,
          replaceById<Invoice>(invoice.id, { paidMinor: paid, ...(full ? { status: "PAID" as const, paidAt: new Date().toISOString() } : {}) }),
        ),
      };
    },
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (updated, { invoice, amountMinor }) =>
      undoToast(
        updated.status === "PAID" ? `${invoice.number} is paid in full` : `Recorded ${formatMoney(amountMinor)} from ${invoice.customerName}`,
        () =>
          void api.invoices.undoPayment(invoice.id, amountMinor).then(
            () => {
              toast.success("Payment taken off");
              void settle();
            },
            (e: Error) => toast.error(e.message),
          ),
        updated.status === "PAID" ? undefined : `${formatMoney(balanceOf(updated))} still to pay.`,
      ),
    onSettled: settle,
  });

  return { remind, send, pay };
}
