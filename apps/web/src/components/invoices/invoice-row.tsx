import type { Invoice } from "@dispatchly/shared";
import { Truncate } from "@/components/data-table/cells";
import { PersonAvatar } from "@/components/common/person-avatar";
import { InvoiceStatusLabel } from "@/components/status";
import { formatMoney, formatMoneyFit } from "@/lib/format";
import { cn } from "@/lib/utils";
import { standingLine } from "./shared";

/**
 * One invoice in the dark list. An overdue one carries a lime marker on its edge and says how late it is in words,
 * so it is found by the word and the shape, not by colour alone.
 */
export function InvoiceRow({ invoice, now, active, onOpen }: { invoice: Invoice; now: number; active: boolean; onOpen: () => void }) {
  const part = invoice.status === "PART_PAID" && invoice.totalMinor > 0;
  return (
    <li
      className={cn(
        "group/row relative flex h-16 items-center rounded-2xl pr-2 pl-3 transition-colors sm:pr-3",
        active ? "theme-light bg-[rgb(236_241_247/0.94)] shadow-[inset_1px_1px_0_rgb(255_255_255/0.9)]" : "hover:bg-white/[0.06]",
      )}
    >
      {invoice.isOverdue ? <span aria-hidden className="dot-accent absolute top-3 bottom-3 left-0.5 w-1 rounded-full" /> : null}
      <button
        type="button"
        data-invoice-row=""
        onClick={onOpen}
        aria-current={active ? "true" : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:gap-3"
      >
        {/* On the narrowest phones the avatar gives its room to the number and name. */}
        <span className="hidden min-[400px]:contents">
          <PersonAvatar name={invoice.customerName} size="lg" />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <Truncate className="text-sm font-medium nums">{invoice.number}</Truncate>
          <Truncate className="text-xs">{invoice.customerName}</Truncate>
          <span className={cn("truncate text-xs nums", invoice.isOverdue ? "font-medium" : "text-muted-foreground")}>{standingLine(invoice, now)}</span>
        </span>
        <span className="hidden w-36 shrink-0 md:block">
          <InvoiceStatusLabel status={invoice.status} overdue={invoice.isOverdue} />
        </span>
        <span className="grid shrink-0 justify-items-end text-sm nums sm:w-28">
          <span title={formatMoney(invoice.totalMinor)} className="max-w-full truncate">
            {formatMoneyFit(invoice.totalMinor)}
          </span>
          {part ? (
            <span role="img" aria-label={`${Math.round((invoice.paidMinor / invoice.totalMinor) * 100)}% paid`} className="mt-1 block h-1 w-16 overflow-hidden rounded-full bg-current/15">
              <span className="block h-full rounded-full bg-current" style={{ width: `${Math.min(100, (invoice.paidMinor / invoice.totalMinor) * 100)}%` }} />
            </span>
          ) : null}
          {/* The status chip has no room beside the amount on a phone, so it sits under it. */}
          <span className="mt-0.5 md:hidden">
            <span className="sr-only">Status: </span>
            <InvoiceStatusLabel status={invoice.status} overdue={invoice.isOverdue} compact />
          </span>
        </span>
      </button>
    </li>
  );
}
