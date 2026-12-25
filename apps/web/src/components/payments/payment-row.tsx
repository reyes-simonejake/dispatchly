import { PAYMENT_LINK_ROLES, type PaymentListItem, REFUND_ROLES } from "@dispatchly/shared";
import { AlertCircle, CircleCheck, CircleSlash, Clock, type LucideIcon, Undo2 } from "lucide-react";
import { Link } from "react-router";
import { Status, type Tone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatMoney } from "@/lib/format";
import { FAILURE_WORDS, isOpenCardPayment, METHOD_LABEL, paymentState, type PaymentTone, refundLeft } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { DemoPay } from "./demo-pay";

const LOOK: Record<PaymentTone, { tone: Tone; icon: LucideIcon }> = {
  received: { tone: "done", icon: CircleCheck },
  waiting: { tone: "atRisk", icon: Clock },
  failed: { tone: "normal", icon: CircleSlash },
  attention: { tone: "actNow", icon: AlertCircle },
  refunded: { tone: "closed", icon: Undo2 },
};

/**
 * One payment: who and what for on the left, the amount on the right, then where it stands in words and only the
 * actions that are allowed for this payment and this person.
 */
export function PaymentRow({ payment: p, onRefund, onCancelLink, cancelling }: { payment: PaymentListItem; onRefund: () => void; onCancelLink: () => void; cancelling: boolean }) {
  const { persona } = useSession();
  const state = paymentState(p);
  const canRefund = REFUND_ROLES.includes(persona.role) && refundLeft(p) > 0;
  const canCancel = PAYMENT_LINK_ROLES.includes(persona.role) && isOpenCardPayment(p);
  const what = p.kind === "DEPOSIT" ? "Deposit" : METHOD_LABEL[p.method];
  // A failed or unfinished payment received nothing, so its amount is not set as money in.
  const counted = p.status === "SUCCEEDED" || p.status === "REFUNDED";
  const hasMore = canRefund || canCancel;
  return (
    <li tabIndex={-1} data-focus-home className="relative rounded-xl px-3 py-3.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset after:pointer-events-none after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-foreground/[0.08] last:after:hidden">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(8.5rem,auto)_10rem] md:gap-x-4">
        <div className="grid min-w-0 gap-1 self-start">
          <p title={p.customerName} className="truncate text-sm leading-tight font-medium">
            {p.customerName}
          </p>
          <p className="text-xs leading-snug text-muted-foreground nums">
            {p.invoiceNumber && p.invoiceId ? (
              <Link to={`/invoices?open=${p.invoiceId}`} className="text-foreground underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:inline-block pointer-coarse:py-1.5">
                {p.invoiceNumber}
              </Link>
            ) : (
              <span>No invoice yet</span>
            )}{" "}
            · {what} · <span className="whitespace-nowrap">{formatDateTime(p.paidAt ?? p.createdAt)}</span>
          </p>
        </div>
        <div className="col-start-2 row-start-1 grid justify-items-end gap-1 self-start text-right md:col-start-3">
          <p className={cn("text-base leading-tight whitespace-nowrap nums", counted ? "font-medium" : "text-muted-foreground")}>{formatMoney(p.amountMinor)}</p>
          {p.refundedMinor > 0 ? <p className="text-xs whitespace-nowrap text-muted-foreground nums">{formatMoney(p.refundedMinor)} refunded</p> : null}
        </div>
        {/* On a phone the status and the actions each take a full line; wider, each has its own column. */}
        <div className="col-span-2 row-start-2 grid min-w-0 justify-items-start gap-1 md:col-span-1 md:col-start-2 md:row-start-1">
          <Status tone={LOOK[state.tone].tone} icon={LOOK[state.tone].icon} label={state.label} className="max-w-full text-xs whitespace-normal" />
          {p.status === "FAILED" && p.failureCode ? <p className="text-xs text-muted-foreground">{FAILURE_WORDS[p.failureCode]}</p> : null}
          {p.pendingRefundMinor > 0 ? (
            <p className="text-xs text-muted-foreground">
              Refund of <span className="nums">{formatMoney(p.pendingRefundMinor)}</span> is waiting for the bank
            </p>
          ) : null}
          {p.pendingDisputeMinor > 0 ? (
            <p className="text-xs text-muted-foreground">
              The customer disputed <span className="nums">{formatMoney(p.pendingDisputeMinor)}</span> with their bank
            </p>
          ) : null}
        </div>
        {hasMore ? (
          <div className="col-span-2 row-start-3 flex flex-wrap justify-end gap-2 md:col-span-1 md:col-start-4 md:row-start-1 md:flex-col md:items-end">
            {canCancel ? (
              <Button variant="outline" size="sm" className="pointer-coarse:h-11" disabled={cancelling} onClick={onCancelLink} aria-label={`Cancel link: cancel the pay link for ${p.invoiceNumber ?? p.customerName}`}>
                Cancel link
              </Button>
            ) : null}
            {canRefund ? (
              <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={onRefund} aria-label={`Refund ${formatMoney(p.amountMinor)} from ${p.customerName}`}>
                <Undo2 aria-hidden />
                Refund
              </Button>
            ) : null}
            {__USE_MOCKS__ && canCancel ? <DemoPay paymentId={p.id} /> : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}
