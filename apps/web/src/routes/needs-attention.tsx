import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Megaphone } from "lucide-react";
import { useNavigate } from "react-router";
import { queries } from "@/api/queries";
import type { DashboardSummary, Invoice, Lead } from "@/api/types";
import { DateCell, IdCell, Missing, MoneyCell, NumberCell, RowActions, TextCell } from "@/components/data-table/cells";
import { EmptyState, ErrorState } from "@/components/states/states";
import { Status } from "@/components/status";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { formatDuration, formatMoney, formatPercent } from "@/lib/format";
import { CHANNEL } from "@/lib/labels";
import { type Lookups, useLookups } from "@/lib/lookups";
import { useScope } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

interface Item {
  id: string;
  ref: string;
  href: string;
  title: string;
  detail: string;
  city: string;
  status: { tone: "actNow" | "atRisk" | "normal"; label: string };
  at: string;
  rank: number;
}

const isOpen = (l: Lead) => l.status === "NEW" || l.status === "ASSIGNED";
const mins = (ms: number) => Math.round(ms / 60_000);

function buildItems(leads: Lead[], invoices: Invoice[], now: number, lk: Lookups): Item[] {
  const items: Item[] = [];
  for (const l of leads.filter(isOpen)) {
    const late = mins(now - Date.parse(l.slaDueAt));
    if (late <= 0 && l.assigneeId !== null) continue;
    items.push({
      id: l.id,
      ref: l.id.replace(/^lead-/, "LD-").toUpperCase(),
      href: `/leads?open=${l.id}`,
      title: late > 0 ? `Reply to ${l.customerName}` : `Find someone to reply to ${l.customerName}`,
      detail: `Wants a ${lk.service(l.serviceId).toLowerCase()} · ${lk.person(l.assigneeId) ?? "no one on it yet"}`,
      city: lk.city(l.cityId),
      status: late > 0 ? { tone: "actNow", label: `Waiting ${formatDuration(late)}` } : { tone: "atRisk", label: "No one on it" },
      at: l.createdAt,
      rank: late > 0 ? 0 : 2,
    });
  }
  for (const i of invoices.filter((x) => x.status === "OVERDUE")) {
    const days = Math.round((now - Date.parse(i.dueAt)) / 86_400_000);
    items.push({
      id: i.id,
      ref: i.number,
      href: `/invoices?open=${i.id}`,
      title: `Remind ${i.customerName} to pay`,
      detail: `${formatMoney(i.totalMinor)} · ${i.lastReminderAt ? "already reminded once" : "not reminded yet"}`,
      city: lk.city(i.cityId),
      status: { tone: "actNow", label: `${days} ${days === 1 ? "day" : "days"} late paying` },
      at: i.dueAt,
      rank: 1,
    });
  }
  return items.sort((a, b) => a.rank - b.rank || a.at.localeCompare(b.at));
}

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

export function NeedsAttentionTable({ limit = 7 }: { limit?: number }) {
  const scope = useScope();
  const now = useNow();
  const lk = useLookups();
  const navigate = useNavigate();
  const leads = useQuery(queries.demoLeads(scope));
  const invoices = useQuery(queries.invoices(scope));

  if (leads.isError || invoices.isError) return <ErrorState what="your to-do list" error={leads.error ?? invoices.error} onRetry={() => void Promise.all([leads.refetch(), invoices.refetch()])} />;
  if (!leads.data || !invoices.data || !lk.ready)
    return (
      <div role="status" className="grid gap-2">
        <span className="sr-only">Loading your to-do list</span>
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-12 rounded-xl" />
        ))}
      </div>
    );

  const items = buildItems(leads.data, invoices.data, now, lk);
  if (items.length === 0) {
    const nothingYet = leads.data.length === 0 && invoices.data.length === 0;
    return nothingYet ? (
      <EmptyState size="panel" icon={CheckCircle2} title="Nothing to do yet" description="When someone asks for a cleaning or a payment runs late, it lands here with what to do next." />
    ) : (
      <EmptyState size="panel" icon={CheckCircle2} title="All caught up" description="Everyone has had a reply, every inquiry has someone on it, and no one is late paying." />
    );
  }

  return (
    <div className="grid gap-3">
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
        {items.slice(0, limit).map((it, index) => (
          <tr key={it.id} tabIndex={0} className={rowClass} onClick={() => navigate(it.href)} onKeyDown={(e) => e.key === "Enter" && navigate(it.href)}>
            <td>
              <IdCell>{it.ref}</IdCell>
            </td>
            <td>
              <TextCell strong primary={it.title} secondary={`${it.city} · ${it.detail}`} />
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
      {items.length > limit ? (
        <p className="px-1 text-xs text-muted-foreground nums">
          {items.length - limit} more on the Inquiries and Invoices pages.
        </p>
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

