import type { Invoice } from "@dispatchly/shared";
import { AlertCircle, Clock, FilePen, ReceiptText } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { formatMoneyFit } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DAY, inSeg, type Seg } from "./shared";

function Tile({ icon: Icon, label, count, billed, hint, seg, onShow, hot }: { icon: LucideIcon; label: string; count: number; billed: number; hint: string; seg: Seg; onShow: (s: Seg) => void; hot?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => onShow(seg)}
      className={cn(
        "surface-card group/tile flex min-w-0 flex-col gap-3 p-4 text-left sm:gap-4 outline-none transition-[box-shadow,transform] hover:-translate-y-px focus-visible:ring-3 focus-visible:ring-ring/50 active:translate-y-0 sm:p-6",
        hot && count > 0 && "ring-2 ring-primary",
      )}
    >
      <span className="flex items-start gap-2 text-sm leading-7 text-muted-foreground">
        <span className={cn("grid size-7 shrink-0 place-items-center rounded-full", hot && count > 0 ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground")}>
          <Icon aria-hidden className="size-4" />
        </span>
        {label}
      </span>
      <span className="text-[1.75rem] leading-none sm:text-[2rem] font-normal tracking-[-0.02em] nums">{count}</span>
      <span className="grid gap-0.5 text-xs text-muted-foreground">
        <span className="nums">
          {count === 0 ? "None right now" : <>Worth <span className="text-foreground">{formatMoneyFit(billed)}</span></>}
        </span>
        <span className="hidden sm:block">{hint}</span>
      </span>
    </button>
  );
}

/** Four tiles that double as shortcuts to the list tabs. Counts come from the list itself; money is the invoice totals, never a balance we work out. */
export function Summary({ invoices, now, onShow }: { invoices: Invoice[]; now: number; onShow: (s: Seg) => void }) {
  const sum = (list: Invoice[]) => list.reduce((s, i) => s + i.totalMinor, 0);
  const of = (seg: Seg) => invoices.filter((i) => inSeg(i, seg));
  const overdue = of("overdue");
  const open = of("open").filter((i) => !i.isOverdue);
  const drafts = of("draft");
  const paid30 = invoices.filter((i) => i.status === "PAID" && i.paidAt !== null && now - Date.parse(i.paidAt) <= 30 * DAY);
  return (
    <section aria-label="Invoices at a glance" className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
      <Tile icon={AlertCircle} label="Overdue" count={overdue.length} billed={sum(overdue)} hint="Past the due date" seg="overdue" onShow={onShow} hot />
      <Tile icon={Clock} label="Waiting for payment" count={open.length} billed={sum(open)} hint="Sent, not due yet" seg="open" onShow={onShow} />
      <Tile icon={FilePen} label="Drafts" count={drafts.length} billed={sum(drafts)} hint="Check them, then send" seg="draft" onShow={onShow} />
      <Tile icon={ReceiptText} label="Paid, last 30 days" count={paid30.length} billed={sum(paid30)} hint="Settled in full" seg="paid" onShow={onShow} />
    </section>
  );
}
