import { ChevronLeft, ChevronRight } from "lucide-react";
import { iconButtonClass } from "@/components/common/icon-button";
import { cn } from "@/lib/utils";

/** Page buttons with ellipses: 1 … 4 5 6 … 12. */
function pageList(current: number, count: number): Array<number | "gap"> {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i);
  const set = new Set([0, count - 1, current - 1, current, current + 1].filter((p) => p >= 0 && p < count));
  const sorted = [...set].sort((a, b) => a - b);
  const out: Array<number | "gap"> = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - (sorted[i - 1] ?? p) > 1) out.push("gap");
    out.push(p);
  });
  return out;
}

// `aria-disabled`, not `disabled`: a disabled button drops keyboard focus on the first and last page.
const arrow = iconButtonClass(
  "sm",
  "size-11 rounded-lg border border-border bg-card hover:bg-muted aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-card sm:size-9 pointer-coarse:size-11! [&_svg]:size-4",
);

/** Previous, page numbers (wider screens) or "2 / 4" (phones), Next. Nothing when there is one page. */
export function Pager({ label, pageIndex, pageCount, onPageChange }: { label: string; pageIndex: number; pageCount: number; onPageChange: (index: number) => void }) {
  if (pageCount <= 1) return null;
  const first = pageIndex <= 0;
  const last = pageIndex >= pageCount - 1;
  return (
    <nav aria-label={label} className="ml-auto flex items-center gap-1">
      <button type="button" aria-label="Previous page" aria-disabled={first} onClick={() => !first && onPageChange(pageIndex - 1)} className={arrow}>
        <ChevronLeft aria-hidden />
      </button>
      {pageList(pageIndex, pageCount).map((p, i) =>
        p === "gap" ? (
          <span key={`gap-${i}`} aria-hidden className="hidden size-9 place-items-center text-sm text-muted-foreground sm:grid">
            …
          </span>
        ) : (
          <button
            key={p}
            type="button"
            aria-label={`Page ${p + 1}`}
            aria-current={p === pageIndex ? "page" : undefined}
            onClick={() => onPageChange(p)}
            className={cn(
              "hidden size-9 place-items-center rounded-lg pointer-coarse:size-11 text-sm leading-none outline-none nums focus-visible:ring-3 focus-visible:ring-ring/50 sm:grid",
              p === pageIndex ? "bg-ink text-ink-foreground" : "text-foreground hover:bg-muted",
            )}
          >
            {p + 1}
          </button>
        ),
      )}
      <span className="min-w-12 text-center text-sm text-muted-foreground nums sm:hidden">
        {pageIndex + 1} / {pageCount}
      </span>
      <button type="button" aria-label="Next page" aria-disabled={last} onClick={() => !last && onPageChange(pageIndex + 1)} className={arrow}>
        <ChevronRight aria-hidden />
      </button>
    </nav>
  );
}

/** "6 to 10 of 17", spoken again when the page changes. */
export function PageRange({ from, to, total, noun }: { from: number; to: number; total: number; noun?: string }) {
  return (
    <p className="text-sm text-muted-foreground nums" aria-live="polite" aria-atomic>
      {total === 0 ? "0" : <><span className="text-foreground">{from} to {to}</span> of <span className="text-foreground">{total}</span></>}
      {noun ? ` ${noun}` : null}
    </p>
  );
}
