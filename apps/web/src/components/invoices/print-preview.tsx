import type { InvoiceDetail } from "@dispatchly/shared";
import { Printer } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDay, formatMoney } from "@/lib/format";

/**
 * The invoice as the customer gets it: paper colours in both themes, A4 on print.
 * Only what the customer may see is here: no discount reason, no void reason, no internal ids, no staff notes.
 */
export function InvoicePaper({ invoice, company, city }: { invoice: InvoiceDetail; company: string | null; city: string }) {
  const draft = invoice.status === "DRAFT";
  const stamp = invoice.status === "VOID" ? "Void" : invoice.status === "PAID" ? "Paid" : draft ? "Draft" : null;
  return (
    <article data-print-area="" aria-label={`Invoice ${invoice.number}`} className="theme-light relative grid gap-8 rounded-xl bg-card p-6 text-foreground ring-1 ring-border sm:p-10">
      <header className="flex flex-wrap items-start justify-between gap-6">
        <div className="grid min-w-0 gap-1">
          {company ? <span className="text-lg font-medium break-words [overflow-wrap:anywhere]">{company}</span> : null}
          <span className="text-xs text-muted-foreground">{city}</span>
        </div>
        <div className="grid min-w-0 justify-items-end gap-1 text-right">
          <span className="text-xl tracking-[-0.02em] break-all nums sm:text-2xl">Invoice {invoice.number}</span>
          {stamp ? <span className="rounded-full border border-foreground px-3 py-0.5 text-xs font-medium">{stamp}</span> : null}
        </div>
      </header>
      <section className="grid gap-6 sm:grid-cols-2">
        <div className="grid min-w-0 gap-1 text-sm">
          <span className="text-xs text-muted-foreground">Bill to</span>
          <span className="font-medium break-words [overflow-wrap:anywhere]">{invoice.customerName}</span>
        </div>
        <dl className="grid gap-1 text-sm sm:justify-self-end">
          <div className="flex justify-between gap-6">
            <dt className="text-muted-foreground">Issued</dt>
            <dd className="nums">{invoice.issuedAt ? formatDay(invoice.issuedAt) : "Not sent yet"}</dd>
          </div>
          <div className="flex justify-between gap-6">
            <dt className="text-muted-foreground">Pay by</dt>
            <dd className="nums">{invoice.dueAt ? formatDay(invoice.dueAt) : draft ? "Set when sent" : "On receipt"}</dd>
          </div>
        </dl>
      </section>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            <th scope="col" className="pb-2 font-normal">Description</th>
            <th scope="col" className="pb-2 text-right font-normal">Qty</th>
            <th scope="col" className="hidden pb-2 text-right font-normal sm:table-cell">Price</th>
            <th scope="col" className="pb-2 text-right font-normal">Amount</th>
          </tr>
        </thead>
        <tbody className="nums">
          {invoice.lines.map((l) => (
            <tr key={l.id} className="border-b border-border align-top">
              <td className="max-w-0 min-w-0 py-3 pr-3 break-words [overflow-wrap:anywhere]">
                {l.description}
                {/* No room for a price column on a phone: it moves under the words. */}
                <span className="block text-xs text-muted-foreground sm:hidden">{formatMoney(l.unitPriceMinor)} each</span>
              </td>
              <td className="py-3 text-right">{l.quantity}</td>
              <td className="hidden py-3 pl-3 text-right whitespace-nowrap sm:table-cell">{formatMoney(l.unitPriceMinor)}</td>
              <td className="py-3 pl-3 text-right break-all sm:whitespace-nowrap sm:break-normal">{formatMoney(l.lineTotalMinor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="grid min-w-0 gap-1.5 justify-self-stretch text-sm nums sm:min-w-72 sm:justify-self-end">
        <div className="flex justify-between gap-6">
          <dt className="text-muted-foreground">Subtotal</dt>
          <dd className="min-w-0 text-right break-all">{formatMoney(invoice.subtotalMinor)}</dd>
        </div>
        {invoice.discountMinor > 0 ? (
          <div className="flex justify-between gap-6">
            <dt className="text-muted-foreground">Discount</dt>
            <dd className="min-w-0 text-right break-all">−{formatMoney(invoice.discountMinor)}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-6">
          <dt className="text-muted-foreground">VAT ({invoice.vatRateBps / 100}%)</dt>
          <dd className="min-w-0 text-right break-all">{formatMoney(invoice.taxMinor)}</dd>
        </div>
        <div className="flex justify-between gap-6 border-t border-border pt-2 font-medium">
          <dt>Total</dt>
          <dd className="min-w-0 text-right break-all">{formatMoney(invoice.totalMinor)}</dd>
        </div>
        {invoice.paidMinor > 0 ? (
          <div className="flex justify-between gap-6 text-muted-foreground">
            <dt>Paid so far</dt>
            <dd className="min-w-0 text-right break-all">−{formatMoney(invoice.paidMinor)}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-6 text-lg font-medium">
          <dt>Amount due</dt>
          <dd className="min-w-0 text-right break-all">{invoice.status === "VOID" ? "Nothing, it is void" : formatMoney(invoice.amountDueMinor)}</dd>
        </div>
      </dl>
      <footer className="border-t border-border pt-4 text-xs text-muted-foreground">Thank you. Questions about this invoice? Reply to the message it came with.</footer>
    </article>
  );
}

/** A dialog that shows the paper and prints just that. The print rules live in index.css and key off `body.printing-invoice`. */
export function PrintPreview({ invoice, company, city, onClose }: { invoice: InvoiceDetail | null; company: string | null; city: string; onClose: () => void }) {
  useEffect(() => {
    if (!invoice) return;
    document.body.classList.add("printing-invoice");
    return () => document.body.classList.remove("printing-invoice");
  }, [invoice]);
  return (
    <Dialog open={invoice !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader className="print:hidden">
          <DialogTitle>Preview</DialogTitle>
          <DialogDescription>This is what {invoice?.customerName ?? "the customer"} gets. Print it, or choose “Save as PDF” in the print window.</DialogDescription>
        </DialogHeader>
        {invoice ? <InvoicePaper invoice={invoice} company={company} city={city} /> : null}
        <DialogFooter className="print:hidden">
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={() => window.print()}>
            <Printer aria-hidden />
            Print
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
