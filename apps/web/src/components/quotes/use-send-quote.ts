import type { Quote } from "@dispatchly/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { p3 } from "@/api/phase3";
import { invalidate } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

/** Sends a draft: it becomes SENT and gets its customer link. Nothing is emailed from here; staff copy the link. */
export function useSendQuote(onSent?: (quote: Quote) => void) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ quote, validDays }: { quote: Pick<Quote, "id" | "customerName">; validDays: number }) => p3.quotes.send(quote.id, { validDays }),
    onSuccess: (sent, { quote }) => {
      toast.success(`Quote for ${quote.customerName} is ready to send`, { description: "Copy the customer link and send it to them." });
      onSent?.(sent);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => invalidate(queryClient, persona.id, "quotes", "dashboard"),
  });
}
