import { AD_SPEND_WRITE_ROLES, costPerMinor, roas, type CampaignReport, type CampaignResult } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Megaphone, Upload } from "lucide-react";
import { Link } from "react-router";
import { queries } from "@/api/queries";
import { InfoTip } from "@/components/common/info-tip";
import { ExportDialog } from "@/components/dashboard/export-dialog";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { InsightGate, InsightHeader } from "@/components/dashboard/insight-page";
import { BigMoney } from "@/components/dashboard/kpi-tile";
import { PairBars } from "@/components/dashboard/pair-bars";
import { type Column, Figure, ReportTable } from "@/components/dashboard/report-table";
import { EmptyState, QueryView } from "@/components/states/states";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney, formatMoneyWhole, moneyForCsv } from "@/lib/format";
import { adKey, adName, backPerPeso, NO_SPEND } from "@/lib/insight-words";
import { CHANNEL } from "@/lib/labels";
import { type Lookups, useLookups } from "@/lib/lookups";
import { useSession } from "@/lib/session";
import { useInsightFilters } from "@/lib/use-insight-filters";
import { cn } from "@/lib/utils";

const csvMoney = (minor: number | null) => (minor === null ? null : moneyForCsv(minor));

/** The return, and a word when the ad is not paying for itself. */
function Return({ row }: { row: CampaignResult }) {
  const back = roas(row.revenueMinor, row.spendMinor);
  if (back === null) {
    const why = row.noSpendReason ? NO_SPEND[row.noSpendReason] : null;
    return (
      <span className="text-xs text-muted-foreground" title={why?.long}>
        {!why ? "Nothing spent" : row.noSpendReason === "NOT_AN_AD" ? "Costs nothing" : "Can’t be worked out"}
      </span>
    );
  }
  return (
    <span className="grid justify-items-start gap-1 @[46rem]:justify-items-end">
      <span className="text-lg leading-none tracking-[-0.01em]">{backPerPeso(back)}</span>
      {back < 1 ? <Status tone="actNow" label="Losing money" /> : <span className="text-xs text-muted-foreground">back per ₱1</span>}
    </span>
  );
}

function PerPerson({ spend, count, noun }: { spend: number | null; count: number; noun: string }) {
  const each = costPerMinor(spend, count);
  return <Figure main={count} sub={each === null ? null : `${formatMoneyWhole(each)} per ${noun}`} />;
}

function columns(max: number, lk: Lookups): Column<CampaignResult>[] {
  const where = (r: CampaignResult) => (r.cityId ? lk.city(r.cityId) : r.campaignId ? "All cities" : null);
  return [
    {
      key: "name",
      header: "Ad or source",
      width: "22%",
      cell: (r) => <Figure main={<span className="font-medium wrap-anywhere">{adName(r)}</span>} sub={[r.name ? CHANNEL[r.channel] : null, where(r)].filter(Boolean).join(" · ") || null} />,
      sort: adName,
      csv: (r) => [adName(r), CHANNEL[r.channel], where(r)],
      csvHeader: ["Ad or source", "Channel", "Where it runs"],
    },
    {
      key: "earned",
      header: "Cost and earnings",
      width: "34%",
      cell: (r) => <PairBars spendMinor={r.spendMinor} revenueMinor={r.revenueMinor} max={max} reason={r.noSpendReason} />,
      sort: (r) => r.revenueMinor,
      csv: (r) => [csvMoney(r.spendMinor), r.noSpendReason ? NO_SPEND[r.noSpendReason].long : null, moneyForCsv(r.revenueMinor), r.jobsCompleted],
      csvHeader: ["Ad cost (PHP)", "Why there is no cost", "Money earned (PHP)", "Jobs finished"],
    },
    {
      key: "return",
      header: "Return",
      align: "right",
      width: "16%",
      cell: (r) => <Return row={r} />,
      sort: (r) => roas(r.revenueMinor, r.spendMinor),
      csv: (r) => {
        const back = roas(r.revenueMinor, r.spendMinor);
        return [back === null ? null : back.toFixed(2), r.impressions, r.clicks];
      },
      csvHeader: ["Money back per ₱1 of ads (ROAS)", "Times shown", "Clicks"],
    },
    {
      key: "asked",
      header: "People asked",
      align: "right",
      cell: (r) => <PerPerson spend={r.spendMinor} count={r.leads} noun="person" />,
      sort: (r) => r.leads,
      csv: (r) => [r.leads, csvMoney(costPerMinor(r.spendMinor, r.leads))],
      csvHeader: ["People who asked", "Cost per person (PHP)"],
    },
    {
      key: "booked",
      header: "Booked",
      align: "right",
      cell: (r) => <PerPerson spend={r.spendMinor} count={r.booked} noun="booking" />,
      sort: (r) => r.booked,
      csv: (r) => [r.booked, csvMoney(costPerMinor(r.spendMinor, r.booked))],
      csvHeader: ["Booked", "Cost per booking (PHP)"],
    },
  ];
}

/** The one sentence the owner came for: what came back for each peso. */
function Verdict({ totals, label }: { totals: CampaignReport["totals"]; label: string }) {
  const back = roas(totals.adRevenueMinor, totals.spendMinor);
  const each = costPerMinor(totals.spendMinor || null, totals.adBooked);
  return (
    <section aria-labelledby="verdict" className="surface-card grid gap-6 p-5 sm:p-7 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1.4fr)] xl:items-end">
      <div className="grid content-start gap-3">
        <h2 id="verdict" className="flex items-center gap-1.5 text-lg font-normal">
          Your return on ads
          <InfoTip label="Return on ads">
            Money earned by jobs from your paid ads, divided by what those ads cost, both in the same period. Advertisers call it ROAS. An ad that brings work paid next month looks worse now and better later.
          </InfoTip>
        </h2>
        {back === null ? (
          <p className="max-w-md text-sm text-muted-foreground">
            There is no ad cost to compare in the {label}, so there is no return to show. Each ad below says why.
          </p>
        ) : (
          <p className="grid gap-2">
            <span className="text-[3.5rem] leading-none tracking-[-0.03em] nums sm:text-[4.5rem]">{backPerPeso(back)}</span>
            <span className="text-[15px]">
              back for every ₱1 you spent on ads{back < 1 ? ". That is less than they cost." : "."}
            </span>
          </p>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-border sm:grid-cols-4">
        {[
          { term: "Ads cost", value: totals.spendMinor ? <BigMoney minor={totals.spendMinor} /> : "—", note: "in this period" },
          { term: "They earned", value: <BigMoney minor={totals.adRevenueMinor} />, note: "from finished jobs" },
          { term: "People asked", value: totals.adLeads, note: totals.spendMinor && totals.adLeads ? `${formatMoney(Math.round(totals.spendMinor / totals.adLeads))} each` : "from these ads" },
          { term: "Booked", value: totals.adBooked, note: each === null ? "so far" : `${formatMoney(each)} each` },
        ].map((s) => (
          <div key={s.term} className="grid content-start gap-1 bg-(--row-bg) p-4">
            <dt className="text-xs text-muted-foreground">{s.term}</dt>
            <dd className="grid gap-1">
              <span className="text-2xl leading-none tracking-[-0.02em] nums">{s.value}</span>
              <span className="text-xs text-muted-foreground nums">{s.note}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function AdsReport({ report, label, updating, canImport }: { report: CampaignReport; label: string; updating: boolean; canImport: boolean }) {
  const lk = useLookups();
  if (report.rows.length === 0)
    return (
      <EmptyState
        icon={Megaphone}
        title="No ad results in this period"
        description="Once people ask about a cleaning or an ad has a cost, each ad shows here with what it brought in."
        action={
          canImport ? (
            <Button asChild variant="ink" className="h-10 rounded-full px-4">
              <Link to="/dashboard/ads/import">Add ad costs</Link>
            </Button>
          ) : undefined
        }
      />
    );
  const max = Math.max(1, ...report.rows.flatMap((r) => [r.revenueMinor, r.spendMinor ?? 0]));
  const reasons = [...new Set(report.rows.flatMap((r) => (r.noSpendReason && r.noSpendReason !== "NOT_AN_AD" ? [r.noSpendReason] : [])))];
  return (
    <div aria-busy={updating} className={cn("grid gap-4 transition-opacity duration-(--duration-base)", updating && "opacity-60")}>
      <Verdict totals={report.totals} label={label} />
      <section aria-labelledby="by-ad" className="surface-card grid gap-4 p-5 sm:p-6">
        <header className="grid gap-1">
          <h2 id="by-ad" className="text-lg font-normal">
            Each ad, side by side
          </h2>
          <p className="text-sm text-muted-foreground">Black is what it cost, lime is what its jobs earned. Lime longer than black means it paid for itself.</p>
        </header>
        <ReportTable caption="Ad results" columns={columns(max, lk)} rows={report.rows} rowKey={adKey} initialSort={{ key: "earned", desc: true }} csvName={`ad-results-${report.period.from}-to-${report.period.to}.csv`} />
        {reasons.length ? (
          <dl className="grid gap-2 rounded-2xl bg-muted p-4 text-sm">
            {reasons.map((r) => (
              <div key={r} className="grid gap-0.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-3">
                <dt className="font-medium">{NO_SPEND[r].short}</dt>
                <dd className="text-muted-foreground">{NO_SPEND[r].long}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </section>
    </div>
  );
}

function AdsScreen() {
  const { persona } = useSession();
  const filters = useInsightFilters();
  const query = useQuery(queries.campaigns(persona.id, filters.query));
  const canWrite = AD_SPEND_WRITE_ROLES.includes(persona.role);
  return (
    <>
      <InsightHeader
        title="Which ads make money"
        description={`What each ad cost and what the jobs from it earned, in the ${filters.period.label}.`}
        actions={
          canWrite ? (
            <>
              <ExportDialog from={filters.period.from} to={filters.period.to} />
              <Button asChild variant="ink" className="h-10 rounded-full px-4">
                <Link to="/dashboard/ads/import">
                  <Upload aria-hidden />
                  Add ad costs
                </Link>
              </Button>
            </>
          ) : undefined
        }
        filters={<FilterBar filters={filters} />}
      />
      <QueryView
        query={query}
        what="your ad results"
        loading={
          <div role="status" className="grid gap-4">
            <span className="sr-only">Loading ad results</span>
            <Skeleton className="h-48 rounded-(--radius-card-size) bg-(--glass-bg-strong)" />
            <Skeleton className="h-96 rounded-(--radius-card-size) bg-(--glass-bg-strong)" />
          </div>
        }
        empty={null}
      >
        {(r) => <AdsReport report={r} label={filters.period.label} updating={query.isPlaceholderData} canImport={canWrite} />}
      </QueryView>
    </>
  );
}

export default function AdsRoute() {
  return (
    <InsightGate>
      <AdsScreen />
    </InsightGate>
  );
}
