import type { InvoiceDetail } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { ReceiptText } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import { queries } from "@/api/queries";
import { Button } from "@/components/ui/button";
import { existingInvoiceOf, invoiceProblem } from "@/lib/invoice-errors";
import { useSession } from "@/lib/session";
import { CreateInvoiceSheet, type InvoiceJob } from "./create-invoice-sheet";
import { canInvoiceJob } from "./shared";
import { useInvoiceMutations } from "./use-invoice-mutations";

/**
 * "Create invoice" on a finished job, or a link to the one it already has. Managers only: nobody else is asked, and the
 * invoices of a job are never requested for them. A job booked from a quote needs no typing (the invoice copies the quote);
 * any other job opens the line editor.
 */
export function JobInvoiceAction({
  job,
  status,
  hasQuote,
}: {
  job: InvoiceJob;
  status: string;
  hasQuote: boolean;
}) {
  const { persona } = useSession();
  const manager = persona.role === "ADMIN" || persona.role === "CITY_MANAGER";
  const eligible = manager && canInvoiceJob(status);
  const navigate = useNavigate();
  const { create } = useInvoiceMutations();
  const [editing, setEditing] = useState(false);
  const invoices = useQuery({
    ...queries.jobInvoices(persona.id, job.id),
    enabled: eligible,
  });
  if (!eligible) return null;

  const live = invoices.data?.items.find((i) => i.status !== "VOID");
  const voided = invoices.data?.items.find((i) => i.status === "VOID");
  const opened = (invoice: Pick<InvoiceDetail, "id" | "number">) => {
    toast.success(`${invoice.number} saved as a draft`, {
      description: "Check it, then send it.",
    });
    void navigate(`/invoices?open=${invoice.id}`);
  };

  if (invoices.isPending)
    return (
      <span className="text-xs text-muted-foreground">
        Checking for an invoice…
      </span>
    );
  // While the line editor is open it stays, even if a live invoice turns up meanwhile: swapping it for a link would wipe what was typed.
  if (live && !editing) {
    return (
      <Button asChild variant="outline">
        <Link to={`/invoices?open=${live.id}`}>
          <ReceiptText aria-hidden />
          Open {live.number}
        </Link>
      </Button>
    );
  }

  const start = () => {
    if (!hasQuote) return setEditing(true);
    // A quoted job sends only its id: the server copies the accepted quote.
    create.mutateAsync({ jobId: job.id }).then(opened, (e: unknown) => {
      if (e instanceof ApiError && e.code === "job_has_no_quote")
        return setEditing(true);
      const existing = existingInvoiceOf(e);
      toast.error(
        invoiceProblem(e),
        existing
          ? {
              action: {
                label: `Open ${existing.number}`,
                onClick: () => void navigate(`/invoices?open=${existing.id}`),
              },
            }
          : undefined,
      );
    });
  };

  return (
    <>
      {live ? null : (
        <div className="flex flex-col items-start gap-1">
          <Button onClick={start} disabled={create.isPending}>
            <ReceiptText aria-hidden />
            {create.isPending ? "Creating…" : "Create invoice"}
          </Button>
          {voided ? (
            <span className="text-xs text-muted-foreground">
              {voided.number} was voided. You can make a new one.
            </span>
          ) : null}
          {invoices.isError ? (
            <span className="text-xs text-muted-foreground">
              We couldn’t check for an existing invoice. If there is one, saving
              will say so.
            </span>
          ) : null}
        </div>
      )}
      <CreateInvoiceSheet
        job={job}
        open={editing}
        onOpenChange={setEditing}
        onCreated={opened}
      />
    </>
  );
}
