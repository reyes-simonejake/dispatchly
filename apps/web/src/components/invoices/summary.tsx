import type { Invoice } from "@dispatchly/shared";
import { formatInteger, formatMoney, formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DAY, inSeg, type Seg } from "./shared";

const COMPACT = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", notation: "compact", maximumFractionDigits: 1 });
/** Whole pesos, or "₱315.5K" once the figure would not fit a quarter of a phone. */
const short = (minor: number) => (Math.abs(minor) >= 10_000_000 ? COMPACT.format(minor / 100) : formatMoneyWhole(minor));

/** What is still owed on one invoice. The list sends it; the subtraction is only for a server that has not yet. */
const owed = (i: Invoice) => i.amountDueMinor ?? Math.max(0, i.totalMinor - i.paidMinor);

interface Cell {
  seg: Seg;
  /** What the eye reads on a phone. */
  label: string;
  /** The rest of the name: always spoken, shown from 640px up. */
  rest?: string;
  amount: number;
  /** One quiet line under the amount. */
  note: React.ReactNode;
}

function Segment({ cell, active, onShow }: { cell: Cell; active: boolean; onShow: (s: Seg) => void }) {
  return (
    <button
      type="button"
      onClick={() => onShow(cell.seg)}
      aria-pressed={active}
      className={cn(
        "flex min-h-[4.5rem] min-w-0 flex-col items-start justify-between gap-2 rounded-xl px-2 py-2.5 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none sm:px-3.5",
        active ? "bg-card shadow-xs ring-1 ring-border" : "hover:bg-card/60",
      )}
    >
      <span className="text-xs leading-none text-muted-foreground">
        {cell.label}
        {cell.rest ? <span className="sr-only sm:not-sr-only">{cell.rest}</span> : null}
      </span>
      <span className="flex w-full min-w-0 flex-col items-start gap-1">
        <span title={formatMoney(cell.amount)} className="max-w-full truncate text-sm leading-none font-medium nums sm:text-base">
          {short(cell.amount)}
        </span>
        <span className="max-w-full truncate text-[11px] leading-none text-muted-foreground nums sm:text-xs">{cell.note}</span>
      </span>
    </button>
  );
}

/**
 * One compact summary. The big figure is what customers still owe you; the four shortcuts split it up (late, not due yet)
 * and add what the tabs below do not show: drafts waiting to be sent and what was paid. The tabs carry the counts, so here it is money.
 */
export function Summary({ invoices, now, seg, onShow }: { invoices: Invoice[]; now: number; seg: Seg; onShow: (s: Seg) => void }) {
  const sum = (list: Invoice[]) => list.reduce((s, i) => s + owed(i), 0);
  const of = (s: Seg) => invoices.filter((i) => inSeg(i, s));
  const overdue = of("overdue");
  const waiting = of("open").filter((i) => !i.isOverdue);
  const drafts = of("draft");
  const paid30 = invoices.filter((i) => i.status === "PAID" && i.paidAt !== null && now - Date.parse(i.paidAt) <= 30 * DAY);
  const late = sum(overdue);
  const notDue = sum(waiting);
  const total = late + notDue;
  const oldest = overdue.reduce((d, i) => (i.dueAt === null ? d : Math.max(d, Math.ceil((now - Date.parse(i.dueAt)) / DAY))), 0);
  const cells: Cell[] = [
    { seg: "overdue", label: "Overdue", amount: late, note: overdue.length === 0 ? "None" : <><span>{overdue.length}</span> {overdue.length === 1 ? "invoice" : "invoices"}</> },
    { seg: "open", label: "Waiting", rest: " for payment", amount: notDue, note: "not due yet" },
    { seg: "draft", label: "Drafts", amount: sum(drafts), note: "not sent" },
    { seg: "paid", label: "Paid", rest: ", last 30 days", amount: paid30.reduce((s, i) => s + i.totalMinor, 0), note: "received" },
  ];
  const cents = String(Math.abs(total % 100)).padStart(2, "0");
  return (
    <section aria-label="Invoices at a glance" className="surface-card grid gap-3 p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] lg:items-center lg:gap-8 lg:p-5">
      <div className="grid min-w-0 gap-1.5 px-1.5 pt-1.5 lg:px-2 lg:pt-0">
        {total === 0 ? (
          <>
            <p className="text-[1.75rem] leading-none font-normal tracking-[-0.02em] sm:text-[2rem]">Nothing is owed</p>
            <p className="text-sm text-muted-foreground">No sent invoice is waiting for payment.</p>
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">Owed to you</p>
            <p title={formatMoney(total)} className="flex min-w-0 items-baseline gap-0.5 text-[2.25rem] leading-none font-normal tracking-[-0.03em] nums sm:text-[2.75rem]">
              <span className="truncate">
                <span className="text-[0.55em] tracking-normal">₱</span>
                {formatInteger(Math.trunc(total / 100))}
              </span>
              <span className="text-[0.5em] tracking-normal text-muted-foreground">.{cents}</span>
            </p>
            <p className="text-sm text-muted-foreground">{late === 0 ? "Nothing is late." : `The oldest is ${oldest} ${oldest === 1 ? "day" : "days"} late.`}</p>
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
