import type { Invoice } from "@dispatchly/shared";
import { formatInteger, formatMoney, formatMoneyFit, formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DAY, inSeg, type Seg } from "./shared";

const COMPACT = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", notation: "compact", maximumFractionDigits: 1 });
/** Whole pesos, or "₱21.4M" once the figure no longer fits a quarter of a phone. */
const short = (minor: number) => (Math.abs(minor) >= 100_000_000 ? COMPACT.format(minor / 100) : formatMoneyWhole(minor));

interface Cell {
  seg: Seg;
  /** What the eye reads on a phone. */
  short: string;
  /** The rest of the name: always spoken, shown from 640px up. */
  rest?: string;
  count: number;
  total: number;
  hot?: boolean;
}

function Segment({ cell, active, onShow }: { cell: Cell; active: boolean; onShow: (s: Seg) => void }) {
  return (
    <button
      type="button"
      onClick={() => onShow(cell.seg)}
      aria-pressed={active}
      className={cn(
        "flex min-h-[4.5rem] min-w-0 flex-col items-start justify-between gap-2 rounded-xl px-2.5 py-2.5 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none sm:px-3.5",
        active ? "bg-card shadow-xs ring-1 ring-border" : "hover:bg-card/60",
      )}
    >
      <span className="text-xs leading-none text-muted-foreground">
        {cell.short}
        {cell.rest ? <span className="sr-only sm:not-sr-only">{cell.rest}</span> : null}
      </span>
      <span className="flex w-full min-w-0 flex-col items-start gap-1">
        {/* The one lime mark in the summary: the same count pill the bell uses, only on the late ones. */}
        <span className={cn("grid h-6 min-w-6 place-items-center text-lg leading-none font-medium nums", cell.hot && cell.count > 0 && "rounded-full bg-primary px-1.5 text-sm text-primary-foreground")}>{cell.count}</span>
        <span title={formatMoney(cell.total)} className="max-w-full truncate text-[11px] leading-none text-muted-foreground nums sm:text-xs">
          {cell.count === 0 ? "None" : short(cell.total)}
        </span>
      </span>
    </button>
  );
}

/**
 * One compact summary: how much is late as the single big figure, then four shortcuts into the list tabs.
 * Counts come from the list itself; money is the invoice totals, never a balance we work out.
 */
export function Summary({ invoices, now, seg, onShow }: { invoices: Invoice[]; now: number; seg: Seg; onShow: (s: Seg) => void }) {
  const sum = (list: Invoice[]) => list.reduce((s, i) => s + i.totalMinor, 0);
  const of = (s: Seg) => invoices.filter((i) => inSeg(i, s));
  const overdue = of("overdue");
  const waiting = of("open").filter((i) => !i.isOverdue);
  const drafts = of("draft");
  const paid30 = invoices.filter((i) => i.status === "PAID" && i.paidAt !== null && now - Date.parse(i.paidAt) <= 30 * DAY);
  const late = sum(overdue);
  const oldest = overdue.reduce((d, i) => (i.dueAt === null ? d : Math.max(d, Math.ceil((now - Date.parse(i.dueAt)) / DAY))), 0);
  const cells: Cell[] = [
    { seg: "overdue", short: "Overdue", count: overdue.length, total: late, hot: true },
    { seg: "open", short: "Waiting", rest: " for payment", count: waiting.length, total: sum(waiting) },
    { seg: "draft", short: "Drafts", count: drafts.length, total: sum(drafts) },
    { seg: "paid", short: "Paid", rest: ", last 30 days", count: paid30.length, total: sum(paid30) },
  ];
  const cents = String(Math.abs(late % 100)).padStart(2, "0");
  return (
    <section aria-label="Invoices at a glance" className="surface-card grid gap-3 p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] lg:items-center lg:gap-8 lg:p-5">
      <div className="grid min-w-0 gap-1.5 px-1.5 pt-1.5 lg:px-2 lg:pt-0">
        {overdue.length === 0 ? (
          <>
            <p className="text-[1.75rem] leading-none font-normal tracking-[-0.02em] sm:text-[2rem]">Nothing is late</p>
            <p className="text-sm text-muted-foreground">{waiting.length === 0 ? "No sent invoice is waiting for payment." : `${formatMoneyFit(sum(waiting))} is waiting for payment, not due yet.`}</p>
          </>
        ) : (
          <>
            <p title={formatMoney(late)} className="flex min-w-0 items-baseline gap-0.5 text-[2.25rem] leading-none font-normal tracking-[-0.03em] nums sm:text-[2.75rem]">
              <span className="truncate">
                <span className="text-[0.55em] tracking-normal">₱</span>
                {formatInteger(Math.trunc(late / 100))}
              </span>
              <span className="text-[0.5em] tracking-normal text-muted-foreground">.{cents}</span>
            </p>
            <p className="text-sm text-muted-foreground">
              late across {overdue.length} {overdue.length === 1 ? "invoice" : "invoices"}
              {oldest > 0 ? `, oldest ${oldest} ${oldest === 1 ? "day" : "days"}` : ""}
            </p>
          </>
        )}
      </div>
      <div className="surface-tile grid grid-cols-4 gap-0.5 p-1">
        {cells.map((c) => (
          <Segment key={c.seg} cell={c} active={seg === c.seg} onShow={onShow} />
        ))}
      </div>
    </section>
  );
}
