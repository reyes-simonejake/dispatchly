import { ratio, type AgeingBucket, type MoneyReport } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Download, HandCoins, PartyPopper, ReceiptText } from "lucide-react";
import { Link } from "react-router";
import { queries } from "@/api/queries";
import { Card } from "@/components/dashboard/card";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { InsightGate, InsightHeader } from "@/components/dashboard/insight-page";
import { BigMoney } from "@/components/dashboard/kpi-tile";
import { Bar, type Column, ReportTable } from "@/components/dashboard/report-table";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadCsv } from "@/lib/csv";
import { formatDateTime, formatMoney, moneyForCsv } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { useSession } from "@/lib/session";
import { useInsightFilters } from "@/lib/use-insight-filters";
import { cn } from "@/lib/utils";

/** Four ages, told apart by fill as well as by the words: grey, lime, striped lime, ink. */
const AGE: Record<AgeingBucket, { label: string; fill: string; to: string }> = {
  NOT_DUE: { label: "Not late yet", fill: "bg-(--chart-4)", to: "/invoices?seg=open" },
  D1_30: { label: "1 to 30 days late", fill: "dot-accent", to: "/invoices?seg=overdue" },
  D31_60: { label: "31 to 60 days late", fill: "hatch-accent ring-1 ring-foreground/60 ring-inset", to: "/invoices?seg=overdue" },
  D61_PLUS: { label: "Over 60 days late", fill: "bg-foreground", to: "/invoices?seg=overdue" },
};

const invoicesWord = (n: number) => `${n} ${n === 1 ? "invoice" : "invoices"}`;

type CityRow = MoneyReport["byCity"][number] & { name: string };

function cityColumns(top: number): Column<CityRow>[] {
  return [
    { key: "name", header: "City", width: "24%", cell: (r) => <span className="font-medium">{r.name}</span>, sort: (r) => r.name, csv: (r) => [r.name] },
    {
      key: "owed",
      header: "Customers owe",
      width: "32%",
      cell: (r) => (
        <span data-wide className="grid gap-1.5">
          <span>{formatMoney(r.outstandingMinor)}</span>
          <Bar share={top ? r.outstandingMinor / top : 0} />
        </span>
      ),
      sort: (r) => r.outstandingMinor,
      csv: (r) => [moneyForCsv(r.outstandingMinor)],
      csvHeader: ["Customers owe (PHP)"],
    },
    { key: "late", header: "Of which late", align: "right", cell: (r) => formatMoney(r.overdueMinor), sort: (r) => r.overdueMinor, csv: (r) => [moneyForCsv(r.overdueMinor)], csvHeader: ["Late (PHP)"] },
    { key: "pay", header: "Pay to send out", align: "right", cell: (r) => formatMoney(r.payoutsDueMinor), sort: (r) => r.payoutsDueMinor, csv: (r) => [moneyForCsv(r.payoutsDueMinor)], csvHeader: ["Approved pay not paid out (PHP)"] },
  ];
}

function Report({ report, updating }: { report: MoneyReport; updating: boolean }) {
  const lk = useLookups();
  const late = report.ageing.filter((a) => a.bucket !== "NOT_DUE");
  const lateMinor = late.reduce((s, a) => s + a.amountMinor, 0);
  const lateCount = late.reduce((s, a) => s + a.invoices, 0);
  const cities = report.byCity.map((c) => ({ ...c, name: lk.city(c.cityId) }));
  const top = Math.max(0, ...cities.map((c) => c.outstandingMinor));
  return (
    <div aria-busy={updating} className={cn("grid gap-4 transition-opacity duration-(--duration-base)", updating && "opacity-60")}>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card
          labelledBy="owed"
          title="What customers owe you"
          info="Invoices that were sent and are not fully paid, including VAT, because that is what the customer has to pay. Late is counted from the day after the due day."
          description={`As of ${formatDateTime(report.asOf)}.`}
          action={
            <Button
              variant="outline"
              size="sm"
              className="h-9 rounded-full px-3.5"
              onClick={() => downloadCsv("money-owed-by-how-late.csv", ["How late", "Invoices", "Amount (PHP)"], report.ageing.map((a) => [AGE[a.bucket].label, a.invoices, moneyForCsv(a.amountMinor)]))}
            >
              <Download aria-hidden />
              Download CSV<span className="sr-only"> of money owed by how late</span>
            </Button>
          }
        >
          {report.outstandingMinor === 0 ? (
            <EmptyState size="panel" icon={PartyPopper} title="Nobody owes you anything" description="Every invoice you sent has been paid." action={<LinkButton to="/invoices">See invoices</LinkButton>} />
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
                <p className="grid gap-2">
                  <span className="text-[2.75rem] leading-none tracking-[-0.02em] sm:text-[3.5rem]">
                    <BigMoney minor={report.outstandingMinor} />
                  </span>
                  <span className="text-sm text-muted-foreground">on {invoicesWord(report.invoicesOutstanding)}</span>
                </p>
                <p className="grid gap-2">
                  <span className="text-2xl leading-none tracking-[-0.02em]">
                    <BigMoney minor={lateMinor} />
                  </span>
                  <span className="text-sm text-muted-foreground">
                    of it is late, on {invoicesWord(lateCount)}
                  </span>
                </p>
              </div>
              <div aria-hidden className="flex h-5 gap-0.5 overflow-hidden rounded-full">
                {report.ageing.map((a) =>
                  a.amountMinor > 0 ? <span key={a.bucket} className={cn("h-full min-w-1.5", AGE[a.bucket].fill)} style={{ flexGrow: ratio(a.amountMinor, report.outstandingMinor) ?? 0, flexBasis: 0 }} /> : null,
                )}
              </div>
              <ul aria-label="How late" className="grid gap-2 @container sm:grid-cols-2 2xl:grid-cols-4">
                {report.ageing.map((a) => (
                  <li key={a.bucket}>
                    <Link to={AGE[a.bucket].to} className="grid h-full content-start gap-1.5 rounded-2xl border border-border bg-(--row-bg) p-4 outline-none transition-colors hover:bg-(--row-hover) focus-visible:ring-3 focus-visible:ring-ring/50">
                      <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span aria-hidden className={cn("size-3 shrink-0 rounded-[3px]", AGE[a.bucket].fill)} />
                        {AGE[a.bucket].label}
                      </span>
                      <span className="text-xl leading-none tracking-[-0.01em] nums">{formatMoney(a.amountMinor)}</span>
                      <span className="text-xs text-muted-foreground">{invoicesWord(a.invoices)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <Button asChild variant="ink" className="h-10 justify-self-start self-start rounded-full px-4">
                <Link to={lateCount ? "/invoices?seg=overdue" : "/invoices?seg=open"}>
                  <ReceiptText aria-hidden />
                  {lateCount ? "Chase the late invoices" : "See the open invoices"}
                </Link>
              </Button>
            </>
          )}
        </Card>
        <Card labelledBy="payouts" title="What you owe your team" info="Commission and partner pay that has been approved but not marked as paid out." description="Approved, not paid out yet.">
          <div className="grid gap-2">
            <span className="text-[2.75rem] leading-none tracking-[-0.02em]">
              <BigMoney minor={report.payoutsDueMinor} />
            </span>
            <span className="text-sm text-muted-foreground">
              {report.payoutsDue === 0 ? "No approved pay is waiting." : `on ${report.payoutsDue} pay ${report.payoutsDue === 1 ? "statement" : "statements"}`}
            </span>
          </div>
          <Button asChild variant="outline" className="mt-auto h-10 justify-self-start self-start rounded-full bg-card px-4">
            <Link to={report.payoutsDue ? "/pay?seg=APPROVED" : "/pay"}>
              <HandCoins aria-hidden />
              {report.payoutsDue ? "Pay them out" : "Go to pay"}
            </Link>
          </Button>
        </Card>
      </div>
      <Card labelledBy="owed-cities" title="City by city">
        <ReportTable caption="Money owed by city" columns={cityColumns(top)} rows={cities} rowKey={(r) => r.cityId} initialSort={{ key: "owed", desc: true }} csvName="money-owed-by-city.csv" />
      </Card>
    </div>
  );
}

function MoneyScreen() {
  const { persona } = useSession();
  const filters = useInsightFilters();
  const query = useQuery(queries.moneyOwed(persona.id, filters.cityId ? { cityId: filters.cityId } : {}));
  return (
    <>
      <InsightHeader title="Money owed" description="Who still has to pay you and who you still have to pay, as of right now." filters={<FilterBar filters={filters} service={false} period={false} />} />
      <QueryView
        query={query}
        what="money owed"
        loading={
          <div role="status" className="grid gap-4">
            <span className="sr-only">Loading money owed</span>
            <Skeleton className="h-96 rounded-(--radius-card-size) bg-(--glass-bg-strong)" />
            <Skeleton className="h-64 rounded-(--radius-card-size) bg-(--glass-bg-strong)" />
          </div>
        }
        empty={null}
      >
        {(r) => <Report report={r} updating={query.isPlaceholderData} />}
      </QueryView>
    </>
  );
}

export default function MoneyRoute() {
  return (
    <InsightGate>
      <MoneyScreen />
    </InsightGate>
  );
}
