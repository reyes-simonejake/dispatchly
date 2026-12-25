import type { InvoiceDetail, Payment } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Ban, Printer, Send } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { queries } from "@/api/queries";
import { ErrorState } from "@/components/states/states";
import { InvoiceStatusLabel } from "@/components/status";
import { GetPaid } from "@/components/payments/get-paid";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDay, formatDateTime, formatMoney } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";
import { isOpenCardPayment, METHOD_LABEL as METHOD } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { useNow } from "@/lib/use-now";
import { standingLine } from "./shared";
import { SendDialog } from "./send-dialog";
import { VoidDialog } from "./void-dialog";

const PAYMENT_STATE: Partial<Record<Payment["status"], string>> = { PENDING: "Waiting, not paid yet", FAILED: "Did not go through", REFUNDED: "Refunded" };

/** Why voiding is not offered, in words, when money has been received. */
export const VOID_BLOCKED = "Money was received on this invoice. Refund it before voiding.";

interface Step {
  at: string;
  label: string;
  note?: string;
  key?: boolean;
}

/** What happened to this invoice, oldest first, drawn only from what the API returned. */
function timelineOf(i: InvoiceDetail): Step[] {
  const steps: Step[] = [{ at: i.createdAt, label: i.jobReference ? `Draft made from job ${i.jobReference}` : "Draft made" }];
  if (i.issuedAt) steps.push({ at: i.issuedAt, label: "Marked as sent", note: i.dueAt ? `Due ${formatDay(i.dueAt)}` : undefined });
  for (const p of i.payments) {
    if (p.status === "SUCCEEDED" || p.status === "REFUNDED") steps.push({ at: p.paidAt ?? p.createdAt, label: `${p.kind === "DEPOSIT" ? "Deposit" : "Payment"} received: ${formatMoney(p.amountMinor)}`, note: METHOD[p.method] });
  }
  if (i.isOverdue && i.dueAt) steps.push({ at: i.dueAt, label: "Became overdue", key: true });
  if (i.status === "PAID" && i.paidAt) steps.push({ at: i.paidAt, label: "Paid in full" });
  if (i.voidedAt) steps.push({ at: i.voidedAt, label: "Voided", note: i.voidReason ?? undefined, key: true });
  return steps.sort((a, b) => a.at.localeCompare(b.at));
}

function Row({ label, value, strong, muted }: { label: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 text-sm", strong && "border-t border-border pt-2 text-base font-medium")}>
      <dt className={cn(!strong && "text-muted-foreground")}>{label}</dt>
      <dd className={cn("nums", muted && "text-muted-foreground")}>{value}</dd>
    </div>
  );
}

/** The sheet's header already names the invoice, so the body only repeats it on the wide side panel. */
export function InvoiceDetailBody({ invoiceId, lk, onPreview, inSheet = false }: { invoiceId: string; lk: Lookups; onPreview: (invoice: InvoiceDetail) => void; inSheet?: boolean }) {
  const { persona } = useSession();
  const query = useQuery(queries.invoice(persona.id, invoiceId));
  const [sending, setSending] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const now = useNow();

  if (query.isPending) {
    return (
      <div role="status" className="grid gap-3">
        <span className="sr-only">Loading the invoice…</span>
        <Skeleton className="h-16 rounded-xl" />
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
      </div>
    );
  }
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} what="this invoice" />;

  const i = query.data;
  const canSend = i.status === "DRAFT";
  const canVoid = i.status !== "VOID";
  const linkOut = i.payments.some(isOpenCardPayment);
  const blocked = i.paidMinor > 0 || linkOut;
  const steps = timelineOf(i);
  return (
    <div tabIndex={-1} data-focus-home className="flex flex-col gap-4 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      <div className={cn("flex flex-wrap items-start justify-between gap-4", inSheet && "hidden")}>
        <div className="grid min-w-0 gap-1">
          <span className="text-sm text-muted-foreground">Invoice</span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-[2rem] leading-none tracking-[-0.02em] break-all nums">{i.number}</h2>
            <InvoiceStatusLabel status={i.status} overdue={i.isOverdue} />
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid min-w-0 leading-tight">
            <span className="line-clamp-2 text-sm font-medium break-words [overflow-wrap:anywhere]">{i.customerName}</span>
            <span className="truncate text-xs text-muted-foreground">{lk.city(i.cityId)}</span>
          </span>
        </div>
      </div>

      {/* The figure the sheet and the side pane agree on: what is still to pay, and where the invoice stands in words. */}
      <div className="grid gap-1 px-1">
        <p className="text-sm text-muted-foreground">{i.status === "PAID" ? "Paid" : i.status === "VOID" ? "Voided" : "Still to pay"}</p>
        <p title={formatMoney(i.status === "PAID" ? i.totalMinor : i.amountDueMinor)} className="text-[2.25rem] leading-none tracking-[-0.03em] break-all nums">
          {formatMoney(i.status === "PAID" ? i.totalMinor : i.status === "VOID" ? i.totalMinor : i.amountDueMinor)}
        </p>
        <p className={cn("text-sm nums", i.isOverdue ? "font-medium" : "text-muted-foreground")}>{standingLine(i, now)}</p>
      </div>

      <GetPaid invoice={i} />

      <dl className="grid grid-cols-2 gap-x-3 gap-y-3 px-1 text-sm sm:grid-cols-4">
        {[
          { label: "Made", value: formatDay(i.createdAt) },
          { label: "Sent", value: i.issuedAt ? formatDay(i.issuedAt) : "Not sent yet" },
          { label: "Due", value: i.dueAt ? formatDay(i.dueAt) : i.status === "DRAFT" ? "Set when sent" : "On receipt" },
          i.voidedAt ? { label: "Voided", value: formatDay(i.voidedAt) } : { label: "Paid", value: i.paidAt ? formatDay(i.paidAt) : "Not yet" },
        ].map((d) => (
          <div key={d.label} className="grid gap-0.5">
            <dt className="text-xs text-muted-foreground">{d.label}</dt>
            <dd className="nums">{d.value}</dd>
          </div>
        ))}
      </dl>

      <section aria-label="What is charged" className="surface-tile overflow-hidden">
        <table className="w-full text-sm">
          <caption className="sr-only">Lines on {i.number}</caption>
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th scope="col" className="px-4 py-2.5 font-normal">What</th>
              <th scope="col" className="w-14 px-2 py-2.5 text-right font-normal">Qty</th>
              <th scope="col" className="px-4 py-2.5 text-right font-normal">Amount</th>
            </tr>
          </thead>
          <tbody>
            {i.lines.map((l) => (
              <tr key={l.id} className="border-b border-border/60 align-top last:border-0">
                <td className="max-w-0 min-w-0 px-4 py-3">
                  <span className="line-clamp-3 break-words [overflow-wrap:anywhere]">{l.description}</span>
                  {l.quantity > 1 ? <span className="block text-xs text-muted-foreground nums">{formatMoney(l.unitPriceMinor)} each</span> : null}
                </td>
                <td className="px-2 py-3 text-right nums">{l.quantity}</td>
                <td className="px-4 py-3 text-right whitespace-nowrap nums">{formatMoney(l.lineTotalMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl aria-label="Invoice totals" className="grid gap-1.5 border-t border-border p-4">
          <Row label="Subtotal" value={formatMoney(i.subtotalMinor)} />
          {i.discountMinor > 0 ? <Row label="Discount" value={`−${formatMoney(i.discountMinor)}`} /> : null}
          <Row label={`VAT (${i.vatRateBps / 100}%)`} value={formatMoney(i.taxMinor)} />
          <Row label="Total" value={formatMoney(i.totalMinor)} strong />
          {i.paidMinor > 0 ? <Row label="Paid so far" value={`−${formatMoney(i.paidMinor)}`} muted /> : null}
          {i.status === "VOID" ? <Row label="Amount due" value="Nothing, it is void" strong /> : <Row label="Amount due" value={formatMoney(i.amountDueMinor)} strong />}
          {i.creditMinor > 0 ? <Row label="Paid over the total" value={formatMoney(i.creditMinor)} muted /> : null}
        </dl>
        {i.discountMinor > 0 && i.discountReason ? (
          <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Why the discount:</span> <span className="break-words [overflow-wrap:anywhere]">{i.discountReason}</span> Only your team sees this. It is left off the customer’s copy.
          </p>
        ) : null}
      </section>

      {i.payments.length > 0 ? (
        <section aria-label="Payments" className="grid gap-2 px-1">
          <h3 className="text-sm text-muted-foreground">Payments</h3>
          <ul className="grid gap-2">
            {i.payments.map((p) => (
              <li key={p.id} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{p.kind === "DEPOSIT" ? "Deposit" : "Payment"}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {METHOD[p.method]}
                    {p.paidAt ? `, ${formatDay(p.paidAt)}` : ""}
                    {PAYMENT_STATE[p.status] ? `, ${PAYMENT_STATE[p.status]?.toLowerCase()}` : ""}
                    {p.refundedMinor > 0 && p.status !== "REFUNDED" ? `, ${formatMoney(p.refundedMinor)} refunded` : ""}
                  </span>
                </span>
                <span className="shrink-0 nums">{formatMoney(p.amountMinor)}</span>
              </li>
            ))}
          </ul>
          <Link to={`/invoices/payments?invoice=${i.id}`} className="justify-self-start text-xs underline underline-offset-4">
            See these in Payments
          </Link>
        </section>
      ) : null}

      <section aria-label="What happened" className="grid gap-3 px-1">
        <h3 className="text-sm text-muted-foreground">What happened</h3>
        <ol className="relative grid gap-3 before:absolute before:top-1.5 before:bottom-1.5 before:left-[3px] before:w-px before:bg-border">
          {steps.map((s) => (
            <li key={`${s.label}-${s.at}`} className="relative grid gap-0.5 pl-5 text-sm">
              <span aria-hidden className={cn("absolute rounded-full", s.key ? "dot-accent top-1 left-[-2px] size-[11px]" : "top-1.5 left-0 size-[7px] bg-foreground")} />
              <span className="flex items-baseline justify-between gap-4">
                <span className={cn("min-w-0 break-words", s.key && "font-medium")}>{s.label}</span>
                <time dateTime={s.at} className="shrink-0 text-xs whitespace-nowrap text-muted-foreground nums">
                  {formatDateTime(s.at)}
                </time>
              </span>
              {s.note ? <span className="text-xs break-words text-muted-foreground [overflow-wrap:anywhere]">{s.note}</span> : null}
            </li>
          ))}
        </ol>
      </section>

      {i.jobId ? (
        <p className="px-1 text-xs text-muted-foreground">
          From job{" "}
          <Link to={`/jobs?open=${i.jobId}`} className="text-foreground underline underline-offset-4">
            {i.jobReference ?? "this job"}
          </Link>
          {i.quoteId ? ", copied from the accepted quote." : "."}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button variant="outline" onClick={() => onPreview(i)}>
          <Printer aria-hidden />
          Preview and print
        </Button>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {canVoid ? (
            <Button variant="outline" disabled={blocked} aria-describedby={blocked ? `void-why-${i.id}` : undefined} onClick={() => setVoiding(true)}>
              <Ban aria-hidden />
              Void this invoice
            </Button>
          ) : null}
          {canSend ? (
            <Button onClick={() => setSending(true)}>
              <Send aria-hidden />
              Send invoice
            </Button>
          ) : null}
        </div>
        {canVoid && blocked ? (
          <p id={`void-why-${i.id}`} className="basis-full text-xs text-muted-foreground">
            {i.paidMinor > 0 ? VOID_BLOCKED : "A pay link is out. Cancel it before voiding."}
          </p>
        ) : null}
      </div>
      <SendDialog invoice={i} open={sending} onOpenChange={setSending} />
      <VoidDialog invoice={i} open={voiding} onOpenChange={setVoiding} />
    </div>
  );
}
