import { type InvoiceDetail, MANUAL_PAYMENT_ROLES, PAYMENT_LINK_ROLES, type PaymentLink } from "@dispatchly/shared";
import { Banknote, Check, Copy, Link2, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Button } from "@/components/ui/button";
import { DemoPay } from "./demo-pay";
import { RecordPaymentDialog } from "./record-payment-dialog";
import { usePaymentMutations } from "./use-payment-mutations";
import { formatMoney } from "@/lib/format";
import { attempts } from "@/lib/money-attempts";
import { isOpenCardPayment, linkUntil, paymentProblem } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { focusIsAdrift } from "@/lib/use-return-focus";
import { useNow } from "@/lib/use-now";

/**
 * How money gets in on one invoice: a card pay link (owner and city manager) or a payment taken by hand (owner).
 * The amount is always the server's: nothing here sends one for a link. Shown only while something is owed.
 */
export function GetPaid({ invoice }: { invoice: InvoiceDetail }) {
  const { persona } = useSession();
  const { payLink, cancelLink } = usePaymentMutations();
  const now = useNow();
  const [recording, setRecording] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const notice = useRef<HTMLDivElement>(null);

  const canLink = PAYMENT_LINK_ROLES.includes(persona.role);
  const canRecord = MANUAL_PAYMENT_ROLES.includes(persona.role);
  const payable = (invoice.status === "SENT" || invoice.status === "PART_PAID") && invoice.amountDueMinor > 0;
  if (!canLink && !canRecord) return null;
  // Why the last try did nothing. It outlives the buttons: the reload that follows may remove them all.
  const why = refused ?? (!payable && payLink.isError ? paymentProblem(payLink.error, "link") : null);

  const open = invoice.payments.find(isOpenCardPayment);
  const link = payLink.data;
  // The link we were handed counts until the invoice says that payment is no longer waiting.
  const known = link ? invoice.payments.find((p) => p.id === link.paymentId) : undefined;
  const shown: PaymentLink | null = link && (!known || isOpenCardPayment(known)) ? link : null;
  const paymentId = shown?.paymentId ?? open?.id ?? null;

  const getLink = () => {
    // The same click tried again keeps its key. A link that failed, ran out or was cancelled changes the count, so the next one is new.
    const closed = invoice.payments.filter((p) => p.method === "CARD" && p.status === "FAILED").length;
    const scope = `${persona.id}:link:${invoice.id}`;
    setRefused(null);
    payLink.mutate({ target: invoice.id, scope, number: invoice.number ?? "the invoice", key: attempts.keyFor(scope, `${invoice.amountDueMinor}:${closed}`, null) });
  };

  return (
    <>
      {why ? (
        <Refusal
          ref={notice}
          message={why}
          onDismiss={() => {
            setRefused(null);
            payLink.reset();
          }}
        />
      ) : null}
      {payable ? (
    <section aria-label="Get paid" className="surface-tile grid grid-cols-[minmax(0,1fr)] gap-3 p-4">
      {shown ? (
        <LinkCard link={shown} now={now} />
      ) : (
        <>
          {open ? (
            <p className="text-sm">
              <span className="font-medium">A pay link for {formatMoney(open.amountMinor)} is out.</span> <span className="text-muted-foreground">Waiting for the customer to pay.</span>
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {canLink ? (
              <Button variant={open ? "outline" : "default"} onClick={getLink} disabled={payLink.isPending}>
                {payLink.isPending ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Link2 aria-hidden />}
                {payLink.isPending ? "Getting the link…" : open ? "Show the link" : "Get pay link"}
              </Button>
            ) : null}
            {canRecord ? (
              <Button variant="outline" disabled={Boolean(open)} aria-describedby={open ? `record-why-${invoice.id}` : undefined} onClick={() => setRecording(true)}>
                <Banknote aria-hidden />
                Record payment
              </Button>
            ) : null}
          </div>
          {canRecord && open ? (
            <p id={`record-why-${invoice.id}`} className="text-xs text-muted-foreground">
              Cancel the link before recording cash or a bank payment.
            </p>
          ) : null}
        </>
      )}

      {payLink.isError && !why ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-card p-3 text-sm ring-1 ring-border">
          <p className="min-w-0 flex-1 basis-48">{paymentProblem(payLink.error, "link")}</p>
          <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={getLink}>
            Try again
          </Button>
        </div>
      ) : null}

      {paymentId && canLink ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <Button variant="ghost" size="sm" className="-ml-2 underline underline-offset-4 pointer-coarse:h-11" disabled={cancelLink.isPending} onClick={() => setConfirming(true)}>
            {cancelLink.isPending ? "Cancelling…" : "Cancel link"}
          </Button>
          {__USE_MOCKS__ ? <DemoPay paymentId={paymentId} /> : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={confirming}
        title="Cancel this pay link?"
        description="The customer will not be able to pay with it any more. You can make a new link afterwards."
        confirmLabel="Cancel the link"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          if (paymentId) cancelLink.mutate({ paymentId }, { onSuccess: () => payLink.reset() });
        }}
      />
    </section>
      ) : null}
      {/* Outside the block above, so a reload that finds nothing to pay does not take an open dialog with it. */}
      {canRecord ? <RecordPaymentDialog invoice={invoice} open={recording} onOpenChange={setRecording} onNotPayable={setRefused} focusFallback={() => notice.current} /> : null}
    </>
  );
}

/** Takes focus when it appears if the thing that had it is gone, so it is read and not only drawn. */
function Refusal({ message, onDismiss, ref }: { message: string; onDismiss: () => void; ref: React.RefObject<HTMLDivElement | null> }) {
  useEffect(() => {
    if (focusIsAdrift(document.activeElement)) ref.current?.focus();
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [ref]);
  return (
    <div ref={ref} tabIndex={-1} role="alert" className="surface-tile flex flex-wrap items-center justify-between gap-2 p-4 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      <p className="min-w-0 flex-1 basis-56 font-medium">{message}</p>
      <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={onDismiss}>
        Got it
      </Button>
    </div>
  );
}

function LinkCard({ link, now }: { link: PaymentLink; now: number }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      toast.success("Link copied", { description: "Send it to the customer yourself. Nothing is sent for you." });
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      field.current?.select();
      toast.error("Copying is blocked here. The link is selected, copy it by hand.");
    }
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3" role="status">
      <div className="grid gap-1">
        <p className="text-sm font-medium">{link.reused ? "Link already open" : "Pay link ready"}</p>
        <p className="text-2xl leading-tight tracking-[-0.02em] break-all nums">{formatMoney(link.amountMinor)}</p>
        <p className="text-sm text-muted-foreground">Link works until {linkUntil(link.expiresAt, now)}. Waiting for the customer to pay.</p>
      </div>
      <div className="flex items-center gap-2">
        <input
          ref={field}
          readOnly
          aria-label="Pay link address"
          value={link.url}
          onFocus={(e) => e.currentTarget.select()}
          className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-card px-3 text-sm text-ellipsis outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11"
        />
        <Button onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}
