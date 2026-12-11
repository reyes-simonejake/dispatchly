import { BellRing, Check, Link2, Printer } from "lucide-react";
import type { Invoice } from "@/api/types";
import { Truncate } from "@/components/data-table/cells";
import { PersonAvatar } from "@/components/common/person-avatar";
import { InvoiceStatusLabel } from "@/components/status";
import { Checkbox } from "@/components/ui/checkbox";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { formatDay, formatMoney, formatMoneyFit } from "@/lib/format";
import { cn } from "@/lib/utils";
import { balanceOf, daysBetween, isOutstanding, paidOf } from "./shared";

export function statusLine(i: Invoice, now: number): string {
  if (i.status === "PAID") return `Paid ${formatDay(i.paidAt ?? i.dueAt)}`;
  if (i.status === "DRAFT") return "Not sent yet";
  const part = paidOf(i) > 0 ? ` · ${formatMoney(balanceOf(i)).replace(/\.\d\d$/, "")} left` : "";
  const d = -daysBetween(i.dueAt, now);
  if (d < 0) return `${Math.abs(d)} ${Math.abs(d) === 1 ? "day" : "days"} late${part}`;
  if (d === 0) return `Due today${part}`;
  return `Due in ${d} ${d === 1 ? "day" : "days"}${part}`;
}

export interface RowMenuActions {
  payInFull: (i: Invoice) => void;
  remind: (i: Invoice) => void;
  copyLink: (i: Invoice) => void;
  preview: (i: Invoice) => void;
}

/** One invoice in the dark list. Right-click (or Shift+F10) for quick actions; j/k or arrows move. */
export function InvoiceRow({
  invoice,
  now,
  active,
  checked,
  onCheck,
  onOpen,
  menu,
}: {
  invoice: Invoice;
  now: number;
  active: boolean;
  checked: boolean;
  onCheck: (v: boolean) => void;
  onOpen: () => void;
  menu: RowMenuActions;
}) {
  const part = isOutstanding(invoice) && paidOf(invoice) > 0;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <li
          className={cn(
            "group/row flex h-16 items-center gap-2 rounded-2xl px-2 sm:gap-3 sm:px-3 transition-colors",
            active ? "theme-light bg-[rgb(236_241_247/0.94)] shadow-[inset_1px_1px_0_rgb(255_255_255/0.9)]" : "hover:bg-white/[0.06]",
          )}
        >
          <Checkbox aria-label={`Select ${invoice.number}`} checked={checked} onCheckedChange={(v) => onCheck(v === true)} />
          <button
            type="button"
            data-invoice-row=""
            onClick={onOpen}
            onKeyDown={(e) => {
              if (e.shiftKey && e.key === "F10") {
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                e.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: r.left + 48, clientY: r.top + r.height / 2 }));
              }
            }}
            aria-current={active ? "true" : undefined}
            className="flex min-w-0 flex-1 items-center gap-2 self-stretch sm:gap-3 rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {/* On the narrowest phones the avatar gives its room to the number and name. */}
            <span className="hidden min-[360px]:contents">
              <PersonAvatar name={invoice.customerName} size="lg" />
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <Truncate className="text-sm font-medium nums">{`# ${invoice.number}`}</Truncate>
              <span className="truncate text-xs sm:hidden">{invoice.customerName}</span>
              <span className="truncate text-xs text-muted-foreground nums">{statusLine(invoice, now)}</span>
            </span>
            <span className="hidden w-28 shrink-0 sm:block">
              <InvoiceStatusLabel status={invoice.status} />
            </span>
            <span className="grid shrink-0 justify-items-end sm:w-28 text-sm nums">
              <span title={formatMoney(invoice.totalMinor)} className="max-w-full truncate">
                {formatMoneyFit(invoice.totalMinor)}
              </span>
              {part ? (
                <span aria-label={`${Math.round((paidOf(invoice) / invoice.totalMinor) * 100)}% paid`} className="mt-1 block h-1 w-16 overflow-hidden rounded-full bg-current/15">
                  <span className="block h-full rounded-full bg-current transition-[width] duration-500" style={{ width: `${(paidOf(invoice) / invoice.totalMinor) * 100}%` }} />
                </span>
              ) : null}
            </span>
          </button>
        </li>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuItem onSelect={onOpen}>Open</ContextMenuItem>
        <ContextMenuItem onSelect={() => menu.preview(invoice)}>
          <Printer aria-hidden />
          Preview and print
        </ContextMenuItem>
        <ContextMenuItem disabled={invoice.status === "DRAFT"} onSelect={() => menu.copyLink(invoice)}>
          <Link2 aria-hidden />
          Copy payment link
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!isOutstanding(invoice)} onSelect={() => menu.remind(invoice)}>
          <BellRing aria-hidden />
          Send reminder
        </ContextMenuItem>
        <ContextMenuItem disabled={!isOutstanding(invoice)} onSelect={() => menu.payInFull(invoice)}>
          <Check aria-hidden />
          Paid in full ({formatMoney(balanceOf(invoice))})
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
