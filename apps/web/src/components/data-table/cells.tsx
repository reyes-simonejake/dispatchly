import { MoreHorizontal } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import type { Money } from "@/api/types";
import { iconButtonClass } from "@/components/common/icon-button";
import { PersonAvatar } from "@/components/common/person-avatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatFull, formatInteger, formatMoney, formatMoneyFit, formatWhen } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/**
 * One cell format per column type, used by every table (Finexy "Recent activities"):
 *   IdCell        13px muted tabular            INV-2203
 *   TextCell      14px medium, truncates + tooltip, optional 12px muted second line
 *   PersonCell    avatar + name (or "Unassigned")
 *   MoneyCell     right aligned, tabular         ₱1,284.50
 *   DateCell      relative: "12 min ago", "Yesterday, 21:29", "Fri", "6 Dec"; full timestamp on hover
 *   NumberCell    right aligned, tabular
 *   RowActions    ⋯ round button, right aligned, opens a menu
 * Status uses <Status> from components/status.
 */

/** Text that truncates and shows the full value in a tooltip only when cut off. */
export function Truncate({ children, className }: { children: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && Boolean(ref.current && ref.current.scrollWidth > ref.current.clientWidth))}>
      <TooltipTrigger asChild>
        <span ref={ref} className={cn("block min-w-0 truncate", className)}>
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" align="start">
        {children}
      </TooltipContent>
    </Tooltip>
  );
}

export function IdCell({ children }: { children: string }) {
  return <Truncate className="text-[13px] text-muted-foreground nums">{children}</Truncate>;
}

/** `strong` is for the row's identifying column only; other text columns stay regular. */
export function TextCell({ primary, secondary, leading, strong = false }: { primary: string; secondary?: ReactNode; leading?: ReactNode; strong?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      {leading}
      <div className="grid min-w-0 gap-0.5">
        <Truncate className={cn("text-sm", strong && "font-medium")}>{primary}</Truncate>
        {secondary ? <span title={typeof secondary === "string" ? secondary : undefined} className="line-clamp-1 lg:line-clamp-2 text-xs break-words text-muted-foreground">{secondary}</span> : null}
      </div>
    </div>
  );
}

export function PersonCell({ name, secondary }: { name: string | null; secondary?: string }) {
  if (name === null) {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden className="size-7 shrink-0 rounded-full border border-dashed border-muted-foreground/60" />
        <span className="text-sm text-muted-foreground">Unassigned</span>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <PersonAvatar name={name} size="sm" />
      <div className="grid min-w-0 gap-0.5">
        <Truncate className="text-sm">{name}</Truncate>
        {secondary ? <span className="truncate text-xs text-muted-foreground">{secondary}</span> : null}
      </div>
    </div>
  );
}

export function MoneyCell({ minor, muted }: { minor: Money | null | undefined; muted?: boolean }) {
  if (minor === null || minor === undefined) return <Missing label="No amount" />;
  return (
    <span title={formatMoney(minor)} className={cn("block truncate text-sm whitespace-nowrap nums", muted && "text-muted-foreground")}>
      {formatMoneyFit(minor)}
    </span>
  );
}

/**
 * The one placeholder for a value that is not there (no phone, no owner, no amount): a muted dash
 * that reads "No phone" to a screen reader. Same width and baseline as a real value, so cells never collapse.
 */
export function Missing({ label, align }: { label: string; align?: "right" }) {
  return (
    <span role="img" aria-label={label} title={label} className={cn("block text-sm text-muted-foreground select-none", align === "right" && "text-right")}>
      —
    </span>
  );
}

export function NumberCell({ value, suffix }: { value: number | null; suffix?: string }) {
  if (value === null) return <Missing label="No value" align="right" />;
  return (
    <span className="text-sm whitespace-nowrap nums">
      {formatInteger(value)}
      {suffix ? <span className="text-muted-foreground">{suffix}</span> : null}
    </span>
  );
}

export function DateCell({ iso, withTime, empty = "Never" }: { iso: string | null; withTime?: boolean; empty?: string }) {
  const now = useNow();
  if (!iso) return <Missing label={empty === "Never" ? "Never" : empty} />;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={iso} className="text-sm whitespace-nowrap nums">
          {formatWhen(iso, now, withTime)}
        </time>
      </TooltipTrigger>
      <TooltipContent side="top">{formatFull(iso)}</TooltipContent>
    </Tooltip>
  );
}

/** The ⋯ menu at the end of a row. Clicks inside never trigger the row click. */
export function RowActions({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint: stops the row-click handler, not an interactive element itself
    <div className="flex justify-end" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={`More actions for ${label}`} className={iconButtonClass("sm", "text-muted-foreground hover:bg-secondary hover:text-foreground data-[state=open]:bg-secondary")}>
          <MoreHorizontal aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Buttons inside the floating ink bulk bar: inverted pills. */
export const bulkButtonClass =
  "inline-flex h-9 items-center gap-2 rounded-full bg-ink-foreground whitespace-nowrap pointer-coarse:h-11 px-4 text-sm font-medium text-ink outline-none hover:bg-ink-foreground/90 focus-visible:ring-3 focus-visible:ring-ink-foreground/50 disabled:opacity-60 [&_svg]:block [&_svg]:size-4";
