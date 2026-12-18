import { CheckCircle2, Megaphone } from "lucide-react";
import { useNavigate } from "react-router";
import type { DashboardSummary } from "@/api/types";
import { DateCell, IdCell, Missing, MoneyCell, NumberCell, RowActions, TextCell } from "@/components/data-table/cells";
import { NeedsYouList } from "@/components/dashboard/needs-you-list";
import { SourcesList } from "@/components/dashboard/sources-list";
import { PageRange, Pager } from "@/components/data-table/pager";
import { EmptyState, ErrorState } from "@/components/states/states";
import { Status } from "@/components/status";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { formatMoney, formatPercent } from "@/lib/format";
import { CHANNEL } from "@/lib/labels";
import { useNeedsYou } from "@/lib/use-needs-you";
import { useUrlPage } from "@/lib/use-url-page";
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

/** Rows per page, the same on every screen size so a page number means the same everywhere. */
const PAGE_SIZE = 5;

/** The count and Previous / Next under a dashboard list. Nothing when it all fits on one page. */
function ListFooter({ label, page }: { label: string; page: ReturnType<typeof useUrlPage> }) {
  if (page.pageCount <= 1) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <PageRange from={page.from} to={page.to} total={page.total} />
      <Pager label={label} pageIndex={page.pageIndex} pageCount={page.pageCount} onPageChange={page.setPage} />
    </div>
  );
}

export function NeedsAttentionTable() {
  const navigate = useNavigate();
  const { leads, invoices, items } = useNeedsYou();
  const page = useUrlPage(items ?? [], "todo", PAGE_SIZE);

  if (leads.isError || invoices.isError) return <ErrorState what="your to-do list" error={leads.error ?? invoices.error} onRetry={() => void Promise.all([leads.refetch(), invoices.refetch()])} />;
  if (!items)
    return (
      <div role="status" className="@container grid gap-2">
        <span className="sr-only">Loading your to-do list</span>
        {Array.from({ length: PAGE_SIZE }, (_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl @[40rem]:h-12" />
        ))}
      </div>
    );

  if (items.length === 0) {
    const nothingYet = leads.data?.length === 0 && invoices.data?.items.length === 0;
    return nothingYet ? (
      <EmptyState size="panel" icon={CheckCircle2} title="Nothing to do yet" description="When someone asks for a cleaning or a payment runs late, it lands here with what to do next." />
    ) : (
      <EmptyState size="panel" icon={CheckCircle2} title="All caught up" description="Everyone has had a reply, every inquiry has someone on it, and no one is late paying." />
    );
  }

  return (
    <div className="@container grid gap-3">
      <div className="@[40rem]:hidden">
        <NeedsYouList items={page.rows} offset={page.from - 1} filler={page.filler} />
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
          {page.rows.map((it, index) => (
            <tr key={it.id} tabIndex={0} className={rowClass} onClick={() => navigate(it.href)} onKeyDown={(e) => e.key === "Enter" && navigate(it.href)}>
              <td>
                <IdCell>{it.ref}</IdCell>
              </td>
              <td>
                <TextCell strong primary={it.title} secondary={[it.city, it.action === "Open" ? it.what : wants(it.what), it.state].join(" · ")} />
              </td>
              <td>
                {/* Solid accent only for the top three; the rest read quieter so the first rows stand out. */}
                <Status tone={it.status.tone === "actNow" && page.from - 1 + index >= 3 ? "atRisk" : it.status.tone} label={it.status.label} />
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
          {page.filler.map((it) => (
            <tr key={`ghost-${it.id}`} aria-hidden className="invisible h-14">
              <td colSpan={5} />
            </tr>
          ))}
        </MiniTable>
      </div>
      <ListFooter label="To-do pages" page={page} />
    </div>
  );
}

export function LeadSourcesTable({ rows }: { rows: DashboardSummary["leadSources"] }) {
  const sorted = [...rows].sort((a, b) => b.revenueMinor - a.revenueMinor);
  const page = useUrlPage(sorted, "source", PAGE_SIZE);
  if (sorted.length === 0)
    return <EmptyState size="panel" icon={Megaphone} title="No inquiries in this period" description="Once people ask about a cleaning, you will see which ad or referral brought them and what each booking cost." />;
  return (
    // The table needs about 52rem for its seven columns; narrower cards get the list.
    <div className="@container grid gap-3">
      <div className="@[52rem]:hidden">
        <SourcesList rows={page.rows} filler={page.filler} />
      </div>
      <div className="hidden @[52rem]:block">
        <MiniTable
          caption="Where customers found us, last 30 days"
          head={[
            { label: "How they found us" },
            { label: "Asked", align: "right", width: "4.5rem" },
            { label: "Booked", align: "right", width: "5rem" },
            { label: "Booked %", align: "right", width: "5.5rem" },
            { label: "Ad cost", align: "right", width: "7rem" },
            { label: "Ad cost per booking", align: "right", width: "9.5rem" },
            { label: "Earned", align: "right", width: "7.5rem" },
          ]}
        >
          {page.rows.map((r) => (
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
          {page.filler.map((r) => (
            <tr key={`ghost-${r.channel}-${r.campaign}`} aria-hidden className="invisible h-14">
              <td colSpan={7} />
            </tr>
          ))}
        </MiniTable>
      </div>
      <ListFooter label="Source pages" page={page} />
    </div>
  );
}

