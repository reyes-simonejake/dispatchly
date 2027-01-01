import { ratio } from "@dispatchly/shared";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { Link } from "react-router";
import { AnimatedNumber } from "@/components/common/animated-number";
import { InfoTip } from "@/components/common/info-tip";
import { formatMoneyWhole, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

/** "₱" small and muted, then the figure: the reference's money style. Counts up on change. */
export function BigMoney({ minor, className }: { minor: number; className?: string }) {
  return (
    <AnimatedNumber
      value={minor}
      className={className}
      format={(n) => {
        const text = formatMoneyWhole(Math.round(n));
        return (
          <>
            <span className="mr-0.5 align-[0.3em] text-[0.55em] opacity-60">{text.slice(0, 1)}</span>
            {text.slice(1)}
          </>
        );
      }}
      label={formatMoneyWhole(minor)}
    />
  );
}

export const Count = ({ value }: { value: number }) => <AnimatedNumber value={value} format={(n) => String(Math.round(n))} />;

/**
 * Change vs the previous period, said as better or worse, not just up or down:
 * a revenue drop and a reply-time rise are both "worse". Better = ink on grey,
 * worse = accent text on accent wash; arrow + words, never colour alone.
 */
export function Delta({ current, previous, lowerIsBetter = false, previousLabel }: { current: number | null; previous: number | null; lowerIsBetter?: boolean; previousLabel: string }) {
  const change = current === null || previous === null ? null : ratio(current - previous, previous);
  if (change === null) return <span className="text-xs text-muted-foreground">Nothing to compare yet</span>;
  if (Math.abs(change) < 0.005) return <span className="text-xs text-muted-foreground">Same as {previousLabel}</span>;
  const up = change > 0;
  const better = lowerIsBetter ? !up : up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-full pr-2.5 pl-1.5 font-medium nums [&_svg]:size-3.5", better ? "bg-secondary text-foreground" : "bg-accent-soft text-foreground")}>
        <Icon aria-hidden />
        <span className="sr-only">{up ? "Up" : "Down"} </span>
        {formatPercent(Math.abs(change))} {better ? "better" : "worse"}
      </span>
      <span className="text-muted-foreground">than {previousLabel}</span>
    </span>
  );
}

/** A KPI value that does not exist yet: a muted dash that reads "No data yet", never 0, NaN or a misleading 0%. */
export function NoValue() {
  return (
    <span role="img" aria-label="No data yet" className="text-muted-foreground/70">
      —
    </span>
  );
}

/**
 * Label (+ ⓘ) → number → one line of context → change. With `to`, the whole tile is one link into the list behind it
 * (a stretched ::after), the ⓘ sits above it, and the tile lifts slightly on hover/focus.
 */
export function KpiTile({ label, info, icon: Icon, value, context, delta, highlight = false, to, linkLabel }: { label: string; info: ReactNode; icon: ComponentType<{ className?: string }>; value: ReactNode; context: ReactNode; delta?: ReactNode; highlight?: boolean; to?: string; linkLabel?: string }) {
  return (
    <div className="group/kpi @container surface-card relative flex min-w-0 flex-col justify-between gap-4 p-5 transition-[translate,box-shadow] duration-(--duration-base) ease-(--ease-out-soft) has-[a:hover]:-translate-y-0.5 has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50 motion-reduce:transition-none motion-reduce:has-[a:hover]:translate-y-0">
      <dt className="pointer-events-none flex items-center gap-2.5 [&_button]:pointer-events-auto [&_button]:relative [&_button]:z-10">
        <span aria-hidden className={cn("hidden size-8 shrink-0 place-items-center rounded-full @[12rem]:grid [&_svg]:block [&_svg]:size-4", highlight ? "bg-primary text-primary-foreground" : "bg-muted")}>
          <Icon />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{label}</span>
        <InfoTip label={label}>{info}</InfoTip>
      </dt>
      <dd className="pointer-events-none grid gap-2">
        {to ? <Link to={to} className="pointer-events-auto absolute inset-0 z-0 rounded-[inherit] outline-none" aria-label={`${label}: ${linkLabel}`} /> : null}
        <span className="text-[2rem] leading-none tracking-[-0.02em] whitespace-nowrap">{value}</span>
        <span className="text-xs text-muted-foreground">{context}</span>
        {delta ? <span className="mt-1.5">{delta}</span> : null}
      </dd>
    </div>
  );
}
