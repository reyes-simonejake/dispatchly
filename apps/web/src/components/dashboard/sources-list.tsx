import type { DashboardSummary } from "@/api/types";
import { formatMoneyWhole, formatPercent } from "@/lib/format";
import { CHANNEL } from "@/lib/labels";
import { cn } from "@/lib/utils";

type Source = DashboardSummary["leadSources"][number];

const adCost = ({ spendMinor, booked }: Source) => {
  if (spendMinor === null) return "No ad cost";
  if (!booked) return `Ads ${formatMoneyWhole(spendMinor)}, no bookings yet`;
  return `Ads ${formatMoneyWhole(spendMinor)} · ${formatMoneyWhole(Math.round(spendMinor / booked))} per booking`;
};

/**
 * "Where they found us" on a narrow card: the source and what it earned, then how many of
 * the people who asked went on to book (words and a bar), then what the ads cost.
 */
export function SourcesList({ rows, filler }: { rows: Source[]; filler: Source[] }) {
  return (
    <ul aria-label="Where customers found us" className="divide-y divide-border">
      {[...rows, ...filler].map((r, index) => {
        const ghost = index >= rows.length;
        const share = r.leads ? r.booked / r.leads : 0;
        return (
          <li key={`${ghost ? "ghost-" : ""}${r.channel}-${r.campaign}`} aria-hidden={ghost || undefined} className={cn("grid gap-2 px-2 py-3.5", ghost && "invisible")}>
            <div className="flex items-start justify-between gap-4">
              <div className="grid min-w-0 gap-0.5">
                <span className="text-[15px] leading-snug font-medium">{CHANNEL[r.channel]}</span>
                <span title={r.campaign ?? undefined} className="truncate text-[13px] text-muted-foreground">
                  {r.campaign ?? "No ad"}
                </span>
              </div>
              <div className="grid shrink-0 justify-items-end gap-0.5">
                <span className="text-[15px] leading-snug font-medium nums">{formatMoneyWhole(r.revenueMinor)}</span>
                <span className="text-[13px] text-muted-foreground">earned</span>
              </div>
            </div>
            <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full origin-left rounded-full bg-foreground" style={{ transform: `scaleX(${Math.min(1, share)})` }} />
            </div>
            <div className="grid gap-0.5 text-[13px] leading-snug text-muted-foreground nums">
              <span>
                <span className="text-foreground">
                  {r.booked} of {r.leads} booked
                </span>
                {r.leads ? ` (${formatPercent(share)})` : null}
              </span>
              <span>{adCost(r)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
