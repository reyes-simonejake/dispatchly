/**
 * Demo only: there is no card page in the browser demo, so this stands in for the customer paying on it. It is only
 * rendered behind `__USE_MOCKS__`, so a real build drops it (and the mock-only address it calls).
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { request } from "@/api/client";
import { Button } from "@/components/ui/button";
import { invalidate } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

export function DemoPay({ paymentId }: { paymentId: string }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const pay = useMutation({
    mutationFn: () => request(`/api/v1/demo/payments/${encodeURIComponent(paymentId)}/pay`, { method: "POST" }),
    onSuccess: () => toast.success("Demo payment received"),
    onError: (e) => toast.error(e.message),
    onSettled: () => invalidate(queryClient, persona.id, "invoices", "payments", "reconciliation", "jobs", "dashboard", "notifications"),
  });
  return (
    <Button variant="outline" size="sm" className="border-dashed pointer-coarse:h-11" disabled={pay.isPending} onClick={() => pay.mutate()}>
      Demo: customer pays
    </Button>
  );
}
