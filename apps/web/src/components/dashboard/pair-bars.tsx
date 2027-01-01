import { formatMoneyWhole } from "@/lib/format";
import { NO_SPEND } from "@/lib/insight-words";
import type { NoSpendReason } from "@dispatchly/shared";
import { cn } from "@/lib/utils";

function Line({ label, minor, share, tone }: { label: string; minor: number; share: number; tone: "cost" | "earned" }) {
  return (
    <span className="grid grid-cols-[3.25rem_minmax(0,1fr)_auto] items-center gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span aria-hidden className="block h-2.5">
        <span
          className={cn("block h-full rounded-r-[4px] transition-[width] duration-500 ease-(--ease-out-soft) motion-reduce:transition-none", tone === "cost" ? "bg-foreground" : "dot-accent")}
          style={{ width: minor > 0 ? `max(${(share * 100).toFixed(2)}%, 3px)` : "0" }}
        />
      </span>
      <span className="min-w-16 text-right text-sm nums">{formatMoneyWhole(minor)}</span>
    </span>
  );
}

/**
 * What an ad cost against what its jobs earned, both on the same scale down the whole table: lime longer than ink means
 * it paid for itself. A cost that is not known has no bar, and says why: it is never drawn as zero.
 */
export function PairBars({ spendMinor, revenueMinor, max, reason }: { spendMinor: number | null; revenueMinor: number; max: number; reason: NoSpendReason | null }) {
  const share = (n: number) => (max > 0 ? n / max : 0);
  return (
    <span data-wide className="grid gap-1.5">
      {spendMinor === null ? (
        <span className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-2 text-xs text-muted-foreground">
          <span>Cost</span>
          <span>{reason ? NO_SPEND[reason].short : "Not known"}</span>
        </span>
      ) : (
        <Line label="Cost" tone="cost" minor={spendMinor} share={share(spendMinor)} />
      )}
      <Line label="Earned" tone="earned" minor={revenueMinor} share={share(revenueMinor)} />
    </span>
  );
}
