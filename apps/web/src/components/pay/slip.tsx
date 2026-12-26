/**
 * The pay slip: the one thing a person checks, so it reads like paper. Each line is a job (or a reason), the amounts
 * stack in one column, and the figure that is actually handed over is the only large one. Used by the manager's
 * statement and by "My pay"; what each is allowed to show is decided by what it passes in.
 */
import type { PayLineKind } from "@dispatchly/shared";
import { Printer, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router";
import { IconButton } from "@/components/common/icon-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDay, formatMoney } from "@/lib/format";
import { LINE_WORDS, signed } from "@/lib/pay-words";
import { cn } from "@/lib/utils";

export interface SlipLine {
  key: string;
  kind: PayLineKind;
  amountMinor: number;
  jobReference: string | null;
  serviceName: string | null;
  completedAt: string | null;
  /** The reason on an adjustment, or how a commission was worked out. */
  note: string | null;
  /** Where the job is, for people who may open it. */
  jobHref?: string;
  /** Draft adjustments only. */
  onRemove?: () => void;
}

export interface SlipProps {
  title: string;
  subtitle: string;
  stamp: ReactNode;
  lines: SlipLine[];
  netMinor: number;
  payoutMinor: number;
  payLabel: string;
  footnote?: string;
}

export function Slip({ title, subtitle, stamp, lines, netMinor, payoutMinor, payLabel, footnote, printing = false }: SlipProps & { printing?: boolean }) {
  return (
    <article {...(printing ? { "data-print-area": "" } : {})} aria-label={`Pay slip: ${title}, ${subtitle}`} className="surface-card min-w-0 p-5 sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl leading-tight font-normal tracking-[-0.01em] break-words">{title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
        </div>
        {stamp}
      </header>
      {lines.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground">There are no lines on this statement.</p>
      ) : (
        <ul aria-label="Lines" className="mt-5 divide-y divide-border border-t border-border">
          {lines.map((l) => (
            <SlipRow key={l.key} line={l} />
          ))}
        </ul>
      )}
      {/* The tear-off: everything above is the working, below is what changes hands. */}
      <div className="mt-1 border-t-2 border-dashed border-foreground/25 pt-5">
        {netMinor !== payoutMinor ? (
          <p className="mb-3 flex justify-between gap-4 text-sm text-muted-foreground">
            <span>Lines add up to</span>
            <span className="nums">{signed(netMinor)}</span>
          </p>
        ) : null}
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <p className="text-sm font-medium">{payLabel}</p>
          <p className="ml-auto min-w-0 text-4xl leading-none font-light tracking-[-0.03em] break-all nums sm:text-5xl">
            <span className="bg-[linear-gradient(transparent_68%,var(--primary)_68%)] px-1">{formatMoney(payoutMinor)}</span>
          </p>
        </div>
        {netMinor < 0 ? <p className="mt-3 text-sm">Deductions are larger than earnings, so nothing is paid this time. {formatMoney(-netMinor)} comes off the next pay.</p> : null}
        {footnote ? <p className="mt-4 text-xs text-muted-foreground">{footnote}</p> : null}
      </div>
    </article>
  );
}

function SlipRow({ line: l }: { line: SlipLine }) {
  const name = l.jobReference ?? LINE_WORDS[l.kind];
  const about = [l.serviceName, l.completedAt ? formatDay(l.completedAt) : null].filter(Boolean).join(", ");
  return (
    <li className="flex items-start gap-3 py-3.5">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="text-sm font-medium break-words">
          {l.jobReference && l.jobHref ? (
            <Link to={l.jobHref} className="rounded-sm underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:inline-block pointer-coarse:py-1">
              {l.jobReference}
            </Link>
          ) : (
            name
          )}
          {about ? <span className="font-normal text-muted-foreground"> {about}</span> : null}
        </p>
        {l.jobReference && l.kind !== "COMMISSION" ? <p className="w-fit text-xs font-medium">{LINE_WORDS[l.kind]}</p> : null}
        {l.note ? <p className="text-xs text-muted-foreground break-words [overflow-wrap:anywhere]">{l.note}</p> : null}
      </div>
      <p className={cn("shrink-0 text-sm nums", l.amountMinor < 0 ? "font-semibold" : "font-medium")}>{signed(l.amountMinor)}</p>
      {l.onRemove ? (
        <IconButton aria-label={`Remove adjustment of ${signed(l.amountMinor)}`} size="sm" className="-my-2 print:hidden" onClick={l.onRemove}>
          <Trash2 aria-hidden />
        </IconButton>
      ) : null}
    </li>
  );
}

/** Print, or save as PDF, just the slip. Uses the same print rules as the invoice preview. */
export function PrintSlip(props: SlipProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    document.body.classList.add("printing-invoice");
    return () => document.body.classList.remove("printing-invoice");
  }, [open]);
  const lines = props.lines.map(({ onRemove: _remove, jobHref: _href, ...l }) => l);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Printer aria-hidden />
        Print
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader className="print:hidden">
            <DialogTitle>Print pay slip</DialogTitle>
            <DialogDescription>Print it, or choose “Save as PDF” in the print window.</DialogDescription>
          </DialogHeader>
          <Slip {...props} lines={lines} printing />
          <DialogFooter className="print:hidden">
            <Button variant="outline" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button onClick={() => window.print()}>
              <Printer aria-hidden />
              Print
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
