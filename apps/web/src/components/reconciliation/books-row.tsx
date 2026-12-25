import type { ReconciliationRow } from "@dispatchly/shared";
import { AlertCircle, CircleCheck, Clock } from "lucide-react";
import { Link } from "react-router";
import { Status } from "@/components/status";
import { formatMoney } from "@/lib/format";
import { MISMATCH_WORDS, mismatchFigures, STATE_LABEL } from "@/lib/payment-words";

const LOOK = {
  MATCHED: { tone: "done", icon: CircleCheck },
  OPEN: { tone: "atRisk", icon: Clock },
  MISMATCH: { tone: "actNow", icon: AlertCircle },
} as const;

/** One invoice against its money. A row with nothing wrong stays short; a flagged one says why in sentences. */
export function BooksRow({ row }: { row: ReconciliationRow }) {
  const figures = [
    { label: "Billed", value: row.totalMinor },
    { label: "Received", value: row.computedPaidMinor },
    row.creditMinor > 0 ? { label: "Owed back", value: row.creditMinor } : { label: "Still to pay", value: row.amountDueMinor },
  ];
  return (
    <li className="relative grid gap-2.5 px-3 py-4 after:pointer-events-none after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-foreground/[0.08] last:after:hidden">
      <div className="grid gap-2.5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center md:gap-6">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="grid min-w-0 gap-1">
            <Link to={`/invoices?open=${row.invoiceId}`} className="justify-self-start text-sm leading-tight font-medium underline underline-offset-4 outline-none break-all nums focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:py-1.5">
              {row.invoiceNumber}
            </Link>
            <p title={row.customerName} className="truncate text-xs leading-tight text-muted-foreground">
              {row.customerName}
            </p>
          </div>
          <Status tone={LOOK[row.state].tone} icon={LOOK[row.state].icon} label={STATE_LABEL[row.state]} className="shrink-0 text-xs" />
        </div>
        <dl className="grid grid-cols-3 gap-x-3 md:w-[24rem] md:text-right">
          {figures.map((f) => (
            <div key={f.label} className="grid min-w-0 gap-0.5">
              <dt className="text-[11px] leading-none text-muted-foreground">{f.label}</dt>
              <dd className="text-sm break-words nums">{formatMoney(f.value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      {row.mismatches.length > 0 ? (
        <ul aria-label={`What to check on ${row.invoiceNumber}`} className="grid gap-1.5 rounded-xl bg-muted p-3">
          {row.mismatches.map((m, i) => {
            const detail = mismatchFigures(m);
            return (
              <li key={i} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 text-sm">
                <span aria-hidden className="dot-accent mt-1.5 size-2 rounded-full" />
                <span>
                  {MISMATCH_WORDS[m.kind]}
                  {detail ? <span className="block text-xs text-muted-foreground nums">{detail}</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}
