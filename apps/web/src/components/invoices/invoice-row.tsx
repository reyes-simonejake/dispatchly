import type { Invoice } from "@dispatchly/shared";
import { AlertCircle } from "lucide-react";
import { Truncate } from "@/components/data-table/cells";
import { PersonAvatar } from "@/components/common/person-avatar";
import { INVOICE_STATUS, Status } from "@/components/status";
import { formatMoney, formatMoneyFit } from "@/lib/format";
import { cn } from "@/lib/utils";
import { standingLine } from "./shared";

/**
 * One invoice in the dark list. The amount is the anchor on the right; the number, the customer and where it
 * stands read down the left. A late invoice says so in plain words, set heavier and led by an icon, so it is
 * found by the words and the shape, never by an edge marker or by colour alone.
 */
export function InvoiceRow({ invoice, now, active, onOpen }: { invoice: Invoice; now: number; active: boolean; onOpen: () => void }) {
  const part = invoice.status === "PART_PAID" && invoice.totalMinor > 0;
  const late = invoice.isOverdue;
  return (
    <li
      className={cn(
        "relative rounded-2xl transition-colors motion-reduce:transition-none",
        active ? "theme-light bg-[rgb(236_241_247/0.94)] shadow-[inset_1px_1px_0_rgb(255_255_255/0.9)]" : "hover:bg-white/[0.06]",
        // A hairline between rows, inset so it stops short of the rounded ends; the open row needs none.
        !active && "after:pointer-events-none after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-foreground/[0.08] last:after:hidden",
      )}
    >
      <button
        type="button"
        data-invoice-row=""
        onClick={onOpen}
        aria-current={active ? "true" : undefined}
        className="grid min-h-[4.75rem] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-2xl px-3 py-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 min-[400px]:grid-cols-[auto_minmax(0,1fr)_auto]"
      >
        {/* On the narrowest phones the avatar gives its room to the name. */}
        <span className="hidden min-[400px]:block">
          <PersonAvatar name={invoice.customerName} size="lg" />
        </span>
        <span className="grid min-w-0 gap-1">
          <Truncate className="text-sm leading-tight font-medium nums">{invoice.number}</Truncate>
          <Truncate className="text-xs leading-tight text-muted-foreground">{invoice.customerName}</Truncate>
          <span className={cn("flex min-w-0 items-center gap-1 text-xs leading-tight nums", late ? "font-medium" : "text-muted-foreground")}>
            {late ? <AlertCircle aria-hidden className="size-3.5 shrink-0" /> : null}
            <span className="truncate">{standingLine(invoice, now)}</span>
          </span>
        </span>
        <span className="grid min-w-0 content-between justify-items-end gap-2 self-stretch">
          <span title={formatMoney(invoice.totalMinor)} className={cn("max-w-full truncate text-base leading-tight nums", late ? "font-semibold" : "font-medium")}>
            {formatMoneyFit(invoice.totalMinor)}
          </span>
          {part ? (
            <span role="img" aria-label={`${Math.round((invoice.paidMinor / invoice.totalMinor) * 100)}% paid`} className="block h-1 w-16 overflow-hidden rounded-full bg-current/15">
              <span className="block h-full rounded-full bg-current" style={{ width: `${Math.min(100, (invoice.paidMinor / invoice.totalMinor) * 100)}%` }} />
            </span>
          ) : null}
          <span className="text-xs">
            <span className="sr-only">Status: </span>
            {late ? <Status tone="normal" label="Overdue" icon={AlertCircle} className="h-auto text-xs font-medium [&_svg]:hidden" /> : <Status {...INVOICE_STATUS[invoice.status]} label={shortLabel(invoice.status)} className="h-auto text-xs" />}
          </span>
        </span>
      </button>
    </li>
  );
}

/** The list has room for one short word; the full "Draft (not sent)" is on the detail. */
const shortLabel = (s: Invoice["status"]) => (s === "DRAFT" ? "Draft" : INVOICE_STATUS[s].label);
