import { CheckCircle2, Megaphone } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";
import type { DashboardSummary } from "@/api/types";
import { DateCell, IdCell, Missing, MoneyCell, NumberCell, RowActions, TextCell } from "@/components/data-table/cells";
import { LIST_LIMIT, NeedsYouList } from "@/components/dashboard/needs-you-list";
import { EmptyState, ErrorState } from "@/components/states/states";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { formatMoney, formatPercent } from "@/lib/format";
import { CHANNEL } from "@/lib/labels";
import { useNeedsYou } from "@/lib/use-needs-you";
import { cn } from "@/lib/utils";

/** The Finexy "Recent Activities" table anatomy, shared by both dashboard tables. */
export function MiniTable({ head, children, caption }: { head: Array<{ label: string; align?: "right"; width?: string; srOnly?: boolean }>; children: React.ReactNode; caption: string }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[40rem] table-fixed border-separate border-spacing-0 text-sm">
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          {head.map((h, i) => (
            <col key={i} style={h.width ? { width: h.width } : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr className="h-10 text-xs text-muted-foreground [&>th]:bg-muted [&>th:first-child]:rounded-l-xl [&>th:last-child]:rounded-r-xl">
            {head.map((h, i) => (
              <th key={i} scope="col" className={cn("px-3 font-normal", h.align === "right" ? "text-right" : "text-left")}>
                {h.srOnly ? <span className="sr-only">{h.label}</span> : h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export const rowClass =
  "h-14 cursor-pointer outline-none [&>td]:bg-(--row-bg) [&>td]:transition-colors hover:[&>td]:bg-(--row-hover) focus-visible:[&>td]:bg-(--row-hover) [&>td]:border-b [&>td]:border-border [&>td]:px-3 last:[&>td]:border-b-0";

/** "Wants an office clean": the table has room for the whole phrase. */
const wants = (service: string) => `Wants ${/^[aeiou]/i.test(service) ? "an" : "a"} ${service.toLowerCase()}`;

export function NeedsAttentionTable({ limit = 7 }: { limit?: number }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { leads, invoices, items } = useNeedsYou();
  // In the URL, so coming back from an item keeps the long list open.
  const showAll = params.get("show") === "all";
  const toggleAll = () => setParams((p) => (showAll ? p.delete("show") : p.set("show", "all"), p), { replace: true, preventScrollReset: true });

  if (leads.isError || invoices.isError) return <ErrorState what="your to-do list" error={leads.error ?? invoices.error} onRetry={() => void Promise.all([leads.refetch(), invoices.refetch()])} />;
  if (!items)
    return (
      <div role="status" className="@container grid gap-2">
        <span className="sr-only">Loading your to-do list</span>
        {Array.from({ length: LIST_LIMIT }, (_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl @[40rem]:h-12" />
        ))}
      </div>
    );

  if (items.length === 0) {
    const nothingYet = leads.data?.length === 0 && invoices.data?.length === 0;
    return nothingYet ? (
      <EmptyState size="panel" icon={CheckCircle2} title="Nothing to do yet" description="When someone asks for a cleaning or a payment runs late, it lands here with what to do next." />
    ) : (
      <EmptyState size="panel" icon={CheckCircle2} title="All caught up" description="Everyone has had a reply, every inquiry has someone on it, and no one is late paying." />
    );
  }

  return (
    <div className="@container grid gap-3">
      <div className="@[40rem]:hidden">
        <NeedsYouList items={items} showAll={showAll} />
      </div>
      <div className="hidden @[40rem]:block">
        <MiniTable
          caption="Needs you now"
          head={[
            { label: "No.", width: "6.5rem" },
            { label: "What to do" },
            { label: "Why", width: "11.5rem" },
            { label: "Since", width: "8.5rem" },
            { label: "Actions", width: "3.5rem", srOnly: true },
          ]}
        >
          {(showAll ? items : items.slice(0, limit)).map((it, index) => (
            <tr key={it.id} tabIndex={0} className={rowClass} onClick={() => navigate(it.href)} onKeyDown={(e) => e.key === "Enter" && navigate(it.href)}>
              <td>
                <IdCell>{it.ref}</IdCell>
              </td>
              <td>
                <TextCell strong primary={it.title} secondary={[it.city, it.action === "Remind" ? it.what : wants(it.what), it.state].join(" · ")} />
              </td>
              <td>
                {/* Solid accent only for the top three; the rest read quieter so the first rows stand out. */}
                <Status tone={it.status.tone === "actNow" && index >= 3 ? "atRisk" : it.status.tone} label={it.status.label} />
              </td>
              <td>
                <DateCell iso={it.at} withTime />
              </td>
              <td className="text-right">
                <RowActions label={it.title}>
                  <DropdownMenuItem onSelect={() => navigate(it.href)}>Open</DropdownMenuItem>
                </RowActions>
              </td>
            </tr>
          ))}
        </MiniTable>
      </div>
      {items.length > LIST_LIMIT ? (
        <Button
          variant="secondary"
          aria-expanded={showAll}
          onClick={toggleAll}
          className={cn("h-11 w-full rounded-full @[40rem]:w-auto @[40rem]:justify-self-start @[40rem]:px-5", items.length <= limit && "@[40rem]:hidden")}
        >
          {showAll ? "Show fewer" : `See all (${items.length})`}
        </Button>
      ) : null}
    </div>
  );
}

export function LeadSourcesTable({ rows }: { rows: DashboardSummary["leadSources"] }) {
  const sorted = [...rows].sort((a, b) => b.revenueMinor - a.revenueMinor);
  if (sorted.length === 0)
    return <EmptyState size="panel" icon={Megaphone} title="No inquiries in this period" description="Once people ask about a cleaning, you will see which ad or referral brought them and what each booking cost." />;
  return (
    <MiniTable
      caption="Where customers found us, last 30 days"
      head={[
        { label: "How they found us" },
        { label: "Asked", align: "right", width: "5.5rem" },
        { label: "Booked", align: "right", width: "5.5rem" },
        { label: "Booked %", align: "right", width: "6rem" },
        { label: "Ad cost", align: "right", width: "7rem" },
        { label: "Ad cost per booking", align: "right", width: "9.5rem" },
        { label: "Earned", align: "right", width: "8rem" },
      ]}
    >
      {sorted.map((r) => (
        <tr key={`${r.channel}-${r.campaign}`} className="h-14 [&>td]:border-b [&>td]:border-border [&>td]:px-3 last:[&>td]:border-b-0">
          <td>
            <TextCell strong primary={CHANNEL[r.channel]} secondary={r.campaign ?? "No ad"} />
          </td>
          <td className="text-right">
            <NumberCell value={r.leads} />
          </td>
          <td className="text-right">
            <NumberCell value={r.booked} />
          </td>
          <td className="text-right nums">{r.leads ? formatPercent(r.booked / r.leads) : <Missing label="No inquiries" align="right" />}</td>
          <td className="text-right">{r.spendMinor === null ? <span className="text-muted-foreground">Free</span> : <MoneyCell minor={r.spendMinor} />}</td>
          <td className="text-right nums">
            {r.spendMinor === null ? <Missing label="No ad cost" align="right" /> : r.booked ? formatMoney(Math.round(r.spendMinor / r.booked)) : <span className="font-medium">No bookings yet</span>}
          </td>
          <td className="text-right">
            <MoneyCell minor={r.revenueMinor} />
          </td>
        </tr>
      ))}
    </MiniTable>
  );
}

