import { PayStatus, type PayRunSummary } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, HandCoins } from "lucide-react";
import { useCallback } from "react";
import { Link, useSearchParams } from "react-router";
import { queries } from "@/api/queries";
import { RowsSkeleton } from "@/components/billing/billing-screen";
import { PageRange, Pager } from "@/components/data-table/pager";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { useTableUrlState } from "@/components/data-table/url-state";
import { BuildRun } from "@/components/pay/build-run";
import { PayTabs } from "@/components/pay/pay-tabs";
import { EmptyState, QueryView } from "@/components/states/states";
import { PayStatusLabel } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { periodLabel } from "@/lib/pay-words";
import { useScope } from "@/lib/session";
import { useClampPage } from "@/lib/use-clamp-page";
import { RouteGate } from "./route-gate";

const PAGE_SIZE = 10;
const TABS = [
  { value: "all", label: "All" },
  { value: "DRAFT", label: "Needs approval" },
  { value: "APPROVED", label: "To be paid" },
  { value: "PAID", label: "Paid" },
];

function RunRow({ run }: { run: PayRunSummary }) {
  const lk = useLookups();
  return (
    <li className="border-b border-foreground/[0.08] last:border-0">
      <Link to={`/pay/runs/${run.id}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 rounded-2xl px-2 py-3.5 outline-none transition-colors hover:bg-white/[0.06] focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none sm:px-3">
        <span className="grid min-w-0 gap-0.5">
          <span className="text-sm font-medium text-balance">{periodLabel(run.periodStart, run.periodEnd)}</span>
          <span className="truncate text-xs text-muted-foreground">
            {lk.city(run.cityId)}, {run.statementCount} {run.statementCount === 1 ? "person" : "people"}
          </span>
          {/* On a phone the status sits under the period, so the dates stay on one line. */}
          <span className="mt-1 sm:hidden">
            <PayStatusLabel status={run.status} />
          </span>
        </span>
        <span className="grid justify-items-end gap-1">
          <span className="text-base font-medium nums">{formatMoney(run.payoutMinor)}</span>
          <span className="max-sm:hidden">
            <PayStatusLabel status={run.status} />
          </span>
        </span>
        <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
      </Link>
    </li>
  );
}

function RunsScreen() {
  const scope = useScope();
  const url = useTableUrlState({ defaultSort: { id: "newest", desc: true } });
  const [, setParams] = useSearchParams();
  const status = PayStatus.safeParse(url.segment).data;
  const page = url.pagination.pageIndex + 1;
  const query = useQuery(queries.payRuns(scope, { status, page, pageSize: PAGE_SIZE }));
  const pastEnd = useClampPage(
    page,
    query.isPlaceholderData ? undefined : query.data?.total,
    PAGE_SIZE,
    useCallback((p: number) => setParams((next) => (p > 1 ? next.set("page", String(p)) : next.delete("page"), next), { replace: true }), [setParams]),
  );

  return (
    <>
      <PayTabs />
      <header className="min-w-0">
        <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] sm:text-[2rem]">Pay</h1>
        <p className="mt-1.5 max-w-[65ch] text-sm text-muted-foreground text-pretty">Who is owed what for finished jobs, twice a month.</p>
      </header>
      <BuildRun />
      <section aria-labelledby="runs-title" className="theme-dark glass-smoke rounded-(--radius-card-size) p-3 text-foreground sm:p-6">
        <div className="flex flex-col gap-3 px-1.5 pt-1 pb-2 sm:px-0 sm:pt-0 md:flex-row md:items-center md:justify-between">
          <h2 id="runs-title" className="text-base font-normal sm:text-lg">
            Pay runs
          </h2>
          <SegmentTabs label="Show pay runs" value={status ?? "all"} onChange={url.setSegment} segments={TABS} />
        </div>
        <QueryView
          query={query}
          what="your pay runs"
          loading={<RowsSkeleton label="Loading pay runs…" />}
          isEmpty={(d) => d.total === 0}
          empty={
            status ? (
              <EmptyState size="panel" icon={HandCoins} title="No pay runs here" description="None are at this step right now." action={<Button variant="outline" onClick={() => url.setSegment("all")}>Show all pay runs</Button>} />
            ) : (
              <EmptyState size="panel" icon={HandCoins} title="No pay runs yet" description="Pick a period above and work it out. It lists what each person earned from finished jobs, ready to check." />
            )
          }
        >
          {(data) =>
            pastEnd ? (
              <RowsSkeleton label="Loading pay runs…" />
            ) : (
              <>
                <ul aria-label="Pay run list" aria-busy={query.isPlaceholderData}>
                  {data.items.map((r) => (
                    <RunRow key={r.id} run={r} />
                  ))}
                </ul>
                <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 px-2 pt-3">
                  <PageRange from={(page - 1) * PAGE_SIZE + 1} to={Math.min(data.total, page * PAGE_SIZE)} total={data.total} noun={data.total === 1 ? "pay run" : "pay runs"} />
                  <Pager label="Pay run pages" pageIndex={page - 1} pageCount={Math.max(1, Math.ceil(data.total / PAGE_SIZE))} onPageChange={(i) => url.onPaginationChange({ pageIndex: i, pageSize: url.pagination.pageSize })} />
                </div>
              </>
            )
          }
        </QueryView>
      </section>
    </>
  );
}

export default function PayRunsRoute() {
  return (
    <RouteGate routeId="pay">
      <RunsScreen />
    </RouteGate>
  );
}
