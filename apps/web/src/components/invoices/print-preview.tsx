import { Printer } from "lucide-react";
import type { Invoice } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDay, formatMoney, VAT_RATE } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";
import { balanceOf, paidOf, paymentLink } from "./shared";

/**
 * The invoice as the customer sees it, on paper colours in both themes. Print uses
 * the browser dialog; the print stylesheet hides everything but this page.
 */
export function PrintPreview({ invoice, lk, company, onClose }: { invoice: Invoice | null; lk: Lookups; company: string; onClose: () => void }) {
  const subtotal = invoice ? Math.round(invoice.totalMinor / (1 + VAT_RATE)) : 0;
  return (
    <Dialog open={invoice !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Preview</DialogTitle>
          <DialogDescription>This is what {invoice?.customerName ?? "the customer"} gets. Print it or save it as a PDF from the print window.</DialogDescription>
        </DialogHeader>
        {invoice ? (
          <article data-print-area="" className="theme-light grid gap-8 rounded-xl bg-card p-8 text-foreground ring-1 ring-border">
            <header className="flex flex-wrap items-start justify-between gap-6">
              <div className="grid gap-1">
                <span className="text-lg font-medium">{company}</span>
                <span className="text-xs text-muted-foreground">{lk.city(invoice.cityId)}</span>
              </div>
              <div className="grid justify-items-end gap-1 text-right">
                <span className="text-2xl tracking-[-0.02em] nums">Invoice {invoice.number}</span>
                <span className="text-xs text-muted-foreground nums">
                  Sent {formatDay(invoice.issuedAt)} · Pay by {formatDay(invoice.dueAt)}
                </span>
              </div>
            </header>
            <section className="grid gap-1 text-sm">
              <span className="text-xs text-muted-foreground">Bill to</span>
              <span className="font-medium">{invoice.customerName}</span>
            </section>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="pb-2 font-normal">What</th>
                  <th className="pb-2 text-right font-normal">Amount</th>
                </tr>
              </thead>
              <tbody className="nums">
                <tr className="border-b border-border">
                  <td className="py-3">{invoice.jobReference ? `Cleaning, job ${invoice.jobReference}` : "Cleaning work and supplies"}</td>
                  <td className="py-3 text-right">{formatMoney(subtotal)}</td>
                </tr>
                <tr className="border-b border-border">
                  <td className="py-3">VAT at {Math.round(VAT_RATE * 100)}%</td>
                  <td className="py-3 text-right">{formatMoney(invoice.totalMinor - subtotal)}</td>
                </tr>
              </tbody>
              <tfoot className="nums">
                <tr>
                  <td className="pt-4 font-medium">Total</td>
                  <td className="pt-4 text-right font-medium">{formatMoney(invoice.totalMinor)}</td>
                </tr>
                {paidOf(invoice) > 0 ? (
                  <tr>
                    <td className="pt-1 text-muted-foreground">Paid so far</td>
                    <td className="pt-1 text-right text-muted-foreground">−{formatMoney(paidOf(invoice))}</td>
                  </tr>
                ) : null}
                <tr>
                  <td className="pt-1 text-lg">Still to pay</td>
                  <td className="pt-1 text-right text-lg">{formatMoney(balanceOf(invoice))}</td>
                </tr>
              </tfoot>
            </table>
            <footer className="grid gap-1 border-t border-border pt-4 text-xs text-muted-foreground">
              <span>Pay online: {paymentLink(invoice)}</span>
              <span>Thank you. Questions about this bill? Reply to the message it came with.</span>
            </footer>
          </article>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={() => window.print()} className="active:scale-[0.98]">
            <Printer aria-hidden />
            Print
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
