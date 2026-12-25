import type { ReconciliationState, ReconciliationSummary } from "@dispatchly/shared";
import { formatInteger, formatMoney, formatMoneyFit } from "@/lib/format";
import { STATE_LABEL } from "@/lib/payment-words";
import { cn } from "@/lib/utils";

const STATES: ReconciliationState[] = ["MISMATCH", "OPEN", "MATCHED"];

const invoicesWord = (n: number) => `${formatInteger(n)} ${n === 1 ? "invoice" : "invoices"}`;

/** The answer first (does anything need a look?), then the three piles as buttons, then the money as a short ledger. */
export function BooksSummary({ summary: s, state, onState }: { summary: ReconciliationSummary; state: ReconciliationState | null; onState: (state: ReconciliationState | null) => void }) {
  const counts: Record<ReconciliationState, number> = { MISMATCH: s.mismatched, OPEN: s.open, MATCHED: s.matched };
  const money = [
    { label: "Billed", value: s.invoicedMinor },
    { label: "Received", value: s.receivedMinor },
    { label: "Refunded", value: s.refundedMinor },
    { label: "Still to come in", value: s.outstandingMinor },
    { label: "Owed back to customers", value: s.creditMinor },
  ];
  return (
    <section aria-label="Books at a glance" className="surface-card grid gap-4 p-3 sm:p-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:items-center lg:gap-8">
      <div className="grid min-w-0 gap-3">
        <div className="grid gap-1.5 px-1.5 pt-1.5 lg:pt-0">
          <p className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] text-balance sm:text-[2.25rem]">
            {s.invoiceCount === 0 ? "Nothing to check" : s.mismatched === 0 ? "Everything adds up" : `${formatInteger(s.mismatched)} to check`}
          </p>
          <p className="text-sm text-muted-foreground">
            {s.invoiceCount === 0 ? "No invoices were sent in these dates." : `Out of ${invoicesWord(s.invoiceCount)} sent in these dates.`}
          </p>
        </div>
        <div className="surface-tile grid grid-cols-3 gap-0.5 p-1">
          {STATES.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={state === key}
              onClick={() => onState(state === key ? null : key)}
              className={cn(
                "grid min-h-16 content-between justify-items-start gap-2 rounded-xl px-2 py-2.5 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none sm:px-3.5",
                state === key ? "bg-card shadow-xs ring-1 ring-border" : "hover:bg-card/60",
              )}
            >
              <span className="flex items-center gap-1.5 text-xs leading-none text-muted-foreground">
                {key === "MISMATCH" && s.mismatched > 0 ? <span aria-hidden className="dot-accent size-2 shrink-0 rounded-full" /> : null}
                {STATE_LABEL[key]}
              </span>
              <span className="text-xl leading-none font-medium nums">{formatInteger(counts[key])}</span>
            </button>
          ))}
        </div>
      </div>
      <dl className="grid gap-2 px-1.5 pb-1 text-sm lg:border-l lg:border-border lg:pl-8">
        {money.map((m) => (
          <div key={m.label} className="flex items-baseline justify-between gap-4">
            <dt className="text-muted-foreground">{m.label}</dt>
            <dd title={formatMoney(m.value)} className="min-w-0 truncate font-medium nums">
              {formatMoneyFit(m.value)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
