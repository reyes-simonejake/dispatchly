import type { Quote } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Copy, FileText, Plus, Send } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { queries } from "@/api/queries";
import { CardButton } from "@/components/data-table/card-button";
import { DateCell, MoneyCell, RowActions, TextCell } from "@/components/data-table/cells";
import { DataTable } from "@/components/data-table/data-table";
import { columnHelper } from "@/components/data-table/features";
import { SearchInput, SegmentTabs } from "@/components/data-table/toolbar";
import { matches, useTableUrlState } from "@/components/data-table/url-state";
import { BookingSheet } from "@/components/booking/booking-sheet";
import { QuoteStatusChip } from "@/components/quotes/quote-chip";
import { QuoteSheet } from "@/components/quotes/quote-sheet";
import { QuoteSummarySheet } from "@/components/quotes/quote-summary";
import { EmptyState, QueryView, TableSkeleton } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { formatMoney } from "@/lib/format";
import { type Lookups, useLookups } from "@/lib/lookups";
import { type QuoteChip, quoteChip, quoteHasLink, quoteLink } from "@/lib/quote-rules";
import { useScope, useSession } from "@/lib/session";
import { useNewParam } from "@/lib/use-new-param";
import { useNow } from "@/lib/use-now";
import { RouteGate, ScreenHeader } from "./route-gate";

type Seg = "all" | QuoteChip;
const LABELS: Record<Seg, string> = { all: "All", draft: "Drafts", sent: "Sent", accepted: "Accepted", declined: "Declined", expired: "Expired" };

const h = columnHelper<Quote>();
function makeColumns(lk: Lookups, showCity: boolean, open: (q: Quote) => void, book: (q: Quote) => void) {
  return [
    h.accessor("customerName", {
      header: "Customer",
      meta: { label: "Customer", width: "28%" },
      sortFn: "text",
      enableHiding: false,
      cell: (c) => <TextCell strong primary={c.getValue()} secondary={[c.row.original.service?.name, showCity ? lk.city(c.row.original.cityId) : null].filter(Boolean).join(" · ") || undefined} />,
    }),
    h.accessor("status", { header: "Status", meta: { label: "Status", width: "9rem" }, enableSorting: false, cell: (c) => <QuoteStatusChip quote={c.row.original} /> }),
    h.accessor("totalMinor", { header: "Total", meta: { label: "Total", width: "10rem", align: "right" }, sortFn: "basic", cell: (c) => <MoneyCell minor={c.getValue()} /> }),
    h.accessor("depositMinor", { header: "Deposit", meta: { label: "Deposit", width: "9rem", align: "right", priority: 3 }, sortFn: "basic", cell: (c) => <MoneyCell minor={c.getValue()} muted /> }),
    h.accessor((q) => q.validUntil ?? "", { id: "validUntil", header: "Open until", meta: { label: "Open until", width: "9rem", priority: 2 }, sortFn: "text", cell: (c) => <DateCell iso={c.row.original.validUntil} empty="Not sent" /> }),
    h.accessor("createdAt", { header: "Made", meta: { label: "Made", width: "8rem", priority: 3 }, sortFn: "text", cell: (c) => <DateCell iso={c.getValue()} /> }),
    h.display({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { width: "3.5rem", align: "right" },
      enableSorting: false,
      enableHiding: false,
      cell: (c) => {
        const q = c.row.original;
        return (
          <RowActions label={`${q.customerName}, ${formatMoney(q.totalMinor)}`}>
            <DropdownMenuItem onSelect={() => open(q)}>{q.status === "DRAFT" ? "Open and send" : "Open details"}</DropdownMenuItem>
            {quoteHasLink(q) && q.publicToken ? (
              <DropdownMenuItem
                onSelect={() => {
                  void navigator.clipboard.writeText(quoteLink(q.publicToken ?? "")).then(
                    () => toast.success("Link copied", { description: "Send it to the customer." }),
                    () => toast.error("Your browser blocked copying. Open the quote and select the link."),
                  );
                }}
              >
                <Copy aria-hidden />
                Copy customer link
              </DropdownMenuItem>
            ) : null}
            {q.status === "ACCEPTED" ? <DropdownMenuItem onSelect={() => book(q)}>Book this job</DropdownMenuItem> : null}
          </RowActions>
        );
      },
    }),
  ];
}

function QuotesTable({ quotes }: { quotes: Quote[] }) {
  const { cityScope } = useSession();
  const lk = useLookups();
  const now = useNow();
  const url = useTableUrlState({ defaultSort: { id: "createdAt", desc: true } });
  const [booking, setBooking] = useState<string | null>(null);
  const { setOpen } = url;
  const open = useMemo(() => (q: Quote) => setOpen(q.id), [setOpen]);
  const columns = useMemo(() => makeColumns(lk, cityScope === null, open, (q) => setBooking(q.id)), [lk, cityScope, open]);
  const searched = useMemo(() => quotes.filter((q) => matches(url.q, q.customerName, q.service?.name ?? "", lk.city(q.cityId))), [quotes, url.q, lk]);
  const rows = useMemo(() => searched.filter((q) => url.segment === "all" || quoteChip(q, now) === url.segment), [searched, url.segment, now]);
  const current = quotes.find((q) => q.id === url.open);

  return (
    <>
      <DataTable
        caption="Quotes"
        noun="quotes"
        columns={columns}
        data={rows}
        getRowId={(q) => q.id}
        sorting={url.sorting}
        onSortingChange={url.onSortingChange}
        pagination={url.pagination}
        onPaginationChange={url.onPaginationChange}
        isFiltered={Boolean(url.q || url.segment !== "all")}
        onClearFilters={url.clearFilters}
        onRowClick={open}
        activeRowId={url.open}
        panelKey={url.segment}
        panelOrder={Object.keys(LABELS)}
        segments={
          <SegmentTabs
            label="Show quotes"
            noun={["quote", "quotes"]}
            value={url.segment}
            onChange={url.setSegment}
            segments={(Object.keys(LABELS) as Seg[]).map((s) => ({ value: s, label: LABELS[s], count: searched.filter((q) => s === "all" || quoteChip(q, now) === s).length }))}
          />
        }
        filters={<SearchInput value={url.q} onChange={url.setQ} placeholder="Search by customer or cleaning…" />}
        renderCard={(q, menu) => (
          <div className="relative flex flex-col gap-3 rounded-xl border border-border p-4">
            <div className="flex items-start gap-3">
              <div className="grid min-w-0 flex-1 gap-0.5">
                <CardButton onClick={() => open(q)}>{q.customerName}</CardButton>
                <span className="truncate text-xs text-muted-foreground">{q.service?.name ?? "Custom items"}</span>
              </div>
              <span className="relative z-10">{menu}</span>
            </div>
            <div className="flex items-center justify-between gap-3 text-sm">
              <QuoteStatusChip quote={q} />
              <span className="nums">{formatMoney(q.totalMinor)}</span>
            </div>
          </div>
        )}
      />
      {current ? (
        <QuoteSummarySheet
          key={current.id}
          open
          onOpenChange={(o) => (o ? undefined : url.setOpen(null))}
          quote={current}
          onBook={(q) => {
            url.setOpen(null);
            setBooking(q.id);
          }}
        />
      ) : null}
      {booking ? <BookingSheet open onOpenChange={(o) => (o ? undefined : setBooking(null))} initial={{ quoteId: booking }} /> : null}
    </>
  );
}

function QuotesHeader({ onNew }: { onNew: () => void }) {
  return (
    <>
      <ScreenHeader
        routeId="quotes"
        actions={
          <Button onClick={onNew}>
            <Plus aria-hidden />
            New quote
          </Button>
        }
      />
    </>
  );
}

function QuotesScreen() {
  const scope = useScope();
  const query = useQuery(queries.quotes(scope));
  const [creating, setCreating] = useNewParam();
  const sheet = <QuoteSheet open={creating} onOpenChange={setCreating} />;
  const wrap = (n: ReactNode) => (
    <>
      <QuotesHeader onNew={() => setCreating(true)} />
      {n}
      {sheet}
    </>
  );
  return (
    <QueryView
      query={query}
      what="your quotes"
      isEmpty={(d) => d.items.length === 0}
      loading={wrap(<TableSkeleton label="Loading quotes" />)}
      wrap={wrap}
      empty={wrap(
        <EmptyState
          icon={FileText}
          title="No quotes yet"
          description="A quote lists what a cleaning includes and costs. Send the customer a link; when they accept, you can book the job."
          action={<Button onClick={() => setCreating(true)}><Send aria-hidden />Make the first quote</Button>}
        />,
      )}
    >
      {({ items, total }) => (
        <>
          <QuotesHeader onNew={() => setCreating(true)} />
          <QuotesTable quotes={items} />
          {total > items.length ? <p className="px-1 text-xs text-muted-foreground">Showing the newest {items.length} of {total} quotes.</p> : null}
          {sheet}
        </>
      )}
    </QueryView>
  );
}

export default function QuotesRoute() {
  const { persona } = useSession();
  // A partner team never sees prices; the route gate also covers a shared link.
  return (
    <RouteGate routeId="quotes">
      <QuotesScreen key={persona.id} />
    </RouteGate>
  );
}
