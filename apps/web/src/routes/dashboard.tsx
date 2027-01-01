import { ratio, type InsightOverview, type InsightResults } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Banknote, BriefcaseBusiness, CalendarCheck2, Tag, Timer } from "lucide-react";
import { useSearchParams } from "react-router";
import { queries } from "@/api/queries";
import { LiveIndicator } from "@/components/common/live-indicator";
import { SwitchPanel } from "@/components/common/switch-panel";
import { AnimatedNumber } from "@/components/common/animated-number";
import { Card } from "@/components/dashboard/card";
import { CompareCard } from "@/components/dashboard/compare-card";
import { CrewCard } from "@/components/dashboard/crew-card";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { FoundUs } from "@/components/dashboard/found-us";
import { InsightGate, InsightHeader, Note } from "@/components/dashboard/insight-page";
import { BigMoney, Count, Delta, KpiTile, NoValue } from "@/components/dashboard/kpi-tile";
import { RevenueChartCard } from "@/components/dashboard/revenue-chart";
import { WaitingCard } from "@/components/dashboard/waiting-card";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { LinkButton } from "@/components/link-button";
import { QueryView } from "@/components/states/states";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoneyWhole } from "@/lib/format";
import type { Period } from "@/lib/insight-period";
import { useLookups } from "@/lib/lookups";
import { useSession } from "@/lib/session";
import { type InsightFilters, useInsightFilters } from "@/lib/use-insight-filters";
import { useNeedsYou } from "@/lib/use-needs-you";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { NeedsAttentionTable } from "./needs-attention";

/** The reply-time goal the business sets; only the owner may read settings, so the demo default stands in here. */
const TARGET_MIN = 15;

const booked = (r: InsightResults) => ratio(r.booked, r.leads);

function BottomCard({ filters }: { filters: InsightFilters }) {
  const [params, setParams] = useSearchParams();
  const { persona } = useSession();
  const tab = params.get("table") === "sources" ? "sources" : "attention";
  const setTab = (v: "attention" | "sources") => setParams((p) => (v === "attention" ? p.delete("table") : p.set("table", v), p), { replace: true });
  const { items } = useNeedsYou();
  const sources = useQuery({ ...queries.campaigns(persona.id, filters.query), enabled: tab === "sources" });
  return (
    <Card
      labelledBy="bottom-card"
      title={tab === "attention" ? "Needs you now" : "Where customers found us"}
      count={tab === "attention" && items?.length ? items.length : undefined}
      info={
        tab === "attention"
          ? "Your to-do list: people still waiting for a reply, inquiries nobody is looking after yet, and customers who are late paying."
          : "How people found you: how many asked and booked in this period, what the ads cost, and what finished jobs from each earned."
      }
      description={tab === "attention" ? "Most urgent first." : `In the ${filters.period.label}.`}
      className="h-full"
      action={
        <SegmentTabs
          label="Show list"
          value={tab}
          onChange={(v) => setTab(v as "attention" | "sources")}
          segments={[
            { value: "attention", label: "Needs you now" },
            { value: "sources", label: "Where they found us" },
          ]}
        />
      }
    >
      <SwitchPanel value={tab} order={["attention", "sources"]}>
        {tab === "attention" ? (
          <NeedsAttentionTable />
        ) : (
          <div className="grid gap-3">
            <QueryView query={sources} what="the ad results" loading={<Skeleton className="h-64 rounded-xl" />} empty={null}>
              {(report) => <FoundUs rows={report.rows} />}
            </QueryView>
            <LinkButton to="/dashboard/ads" variant="outline" size="sm">
              See what each ad earns
            </LinkButton>
          </div>
        )}
      </SwitchPanel>
    </Card>
  );
}

/**
 * Bento on CSS grid areas, so rows align and nothing is left ragged:
 *   >= 1440   leads | KPIs (2x2) | chart     then  crew | needs attention (2 cols)
 *   1024-1439 KPIs (4 across) / leads | chart / needs attention / crew (2-col list)
 *   < 1024    one column, most urgent first
 */
function Bento({ report, filters, updating }: { report: InsightOverview; filters: InsightFilters; updating: boolean }) {
  const lk = useLookups();
  const period: Period = filters.period;
  const prev = period.previousLabel;
  const { current, previous } = report;
  const fresh = isEmpty(report);
  const noLeads = current.leads === 0;
  const m = current.medianFirstResponseMinutes;
  return (
    <div aria-busy={updating} className={cn("grid gap-4 transition-opacity duration-(--duration-base)", updating && "opacity-60")}>
      {report.unpricedJobs > 0 ? (
        <Note icon={<Tag aria-hidden />} action={<LinkButton to="/jobs?seg=done" variant="outline" size="sm">See finished jobs</LinkButton>}>
          {report.unpricedJobs === 1 ? "1 finished job has no price" : `${report.unpricedJobs} finished jobs have no price`}, so {report.unpricedJobs === 1 ? "it adds" : "they add"} nothing to the money earned. Add an invoice to count {report.unpricedJobs === 1 ? "it" : "them"}.
        </Note>
      ) : null}
      <div className="bento grid gap-4">
        <div className="min-w-0 [grid-area:leads]">
          <WaitingCard waiting={report.waiting} quiet={fresh} lk={lk} cityId={filters.cityId} serviceId={filters.serviceId} targetMinutes={TARGET_MIN} />
        </div>
        <div className="@container min-w-0 [grid-area:kpi]">
          <dl className="grid h-full grid-cols-1 gap-4 @sm:grid-cols-2 @[50rem]:grid-cols-4">
            <KpiTile
              highlight
              label="Money earned"
              icon={Banknote}
              info={`What jobs finished in the ${period.label} were worth, before VAT, paid or not. Higher is better. The chip compares it with ${prev}.`}
              value={fresh ? <NoValue /> : <BigMoney minor={current.revenueMinor} />}
              context={fresh ? "Fills in after your first finished job" : `${formatMoneyWhole(current.collectedMinor)} paid so far`}
              to="/jobs?seg=done"
              linkLabel="see the finished jobs"
              delta={<Delta current={current.revenueMinor} previous={previous.revenueMinor} previousLabel={prev} />}
            />
            <KpiTile
              label="Jobs finished"
              icon={BriefcaseBusiness}
              info={`How many cleanings your team finished in the ${period.label}. Higher is better. The chip compares it with ${prev}.`}
              value={fresh ? <NoValue /> : <Count value={current.jobsCompleted} />}
              context={fresh ? "Counts every cleaning your team finishes" : current.jobsCompleted === 0 ? "None finished in this period" : "In this period"}
              to="/jobs?seg=done"
              linkLabel="see the finished jobs"
              delta={<Delta current={current.jobsCompleted} previous={previous.jobsCompleted} previousLabel={prev} />}
            />
            <KpiTile
              label="People who booked"
              icon={CalendarCheck2}
              info={`Out of everyone who first asked in the ${period.label}, how many have booked since. Recent periods can still go up, because people book later. Higher is better.`}
              value={noLeads ? <NoValue /> : <AnimatedNumber value={(booked(current) ?? 0) * 100} format={(n) => `${Math.round(n)}%`} />}
              context={noLeads ? "Shows once people start asking" : `${current.booked} of ${current.leads} so far. Recent ones may still book.`}
              to="/leads?seg=closed"
              linkLabel="see inquiries that were answered"
              delta={<Delta current={booked(current)} previous={booked(previous)} previousLabel={prev} />}
            />
            <KpiTile
              label="Typical first reply"
              icon={Timer}
              info={`How long a new customer usually waited for your first reply. People still waiting aren’t in it. Aim for under ${TARGET_MIN} minutes; shorter is better.`}
              value={
                m === null ? (
                  <NoValue />
                ) : (
                  <AnimatedNumber value={m} format={(n) => <>{Math.round(n)}<span className="ml-1 text-[0.5em] text-muted-foreground">min</span></>} label={`${Math.round(m)} minutes`} />
                )
              }
              context={m === null ? "Shows after your first reply" : m > TARGET_MIN ? `Slower than the ${TARGET_MIN} min goal` : `Goal: under ${TARGET_MIN} min`}
              to="/leads?seg=overdue"
              linkLabel="see people waiting too long"
              delta={<Delta lowerIsBetter current={m} previous={previous.medianFirstResponseMinutes} previousLabel={prev} />}
            />
          </dl>
        </div>
        <div className="min-w-0 [grid-area:chart]">
          <RevenueChartCard report={report} periodLabel={period.label} />
        </div>
        <div className="min-w-0 [grid-area:table]">
          <BottomCard filters={filters} />
        </div>
        <div className="min-w-0 [grid-area:crew]">
          <CrewCard cityId={filters.cityId} />
        </div>
      </div>
      <CompareCard report={report} lk={lk} periodLabel={period.label} />
    </div>
  );
}

function greeting(hour: number) {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

const isEmpty = (r: InsightOverview) => r.current.revenueMinor === 0 && r.current.jobsCompleted === 0 && r.current.leads === 0 && r.waiting.leads === 0 && r.previous.jobsCompleted === 0;

function DashboardSkeleton() {
  const block = "rounded-(--radius-card-size) bg-(--glass-bg-strong)";
  return (
    <div role="status" className="bento grid gap-4">
      <span className="sr-only">Loading dashboard</span>
      <Skeleton className={cn(block, "h-96 [grid-area:leads]")} />
      <div className="grid grid-cols-2 gap-4 [grid-area:kpi] lg:grid-cols-4 min-[1440px]:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className={cn(block, "h-44")} />
        ))}
      </div>
      <Skeleton className={cn(block, "h-96 [grid-area:chart]")} />
      <Skeleton className={cn(block, "h-96 [grid-area:table]")} />
      <Skeleton className={cn(block, "h-72 [grid-area:crew]")} />
    </div>
  );
}

function OverviewScreen() {
  const { persona } = useSession();
  const now = useNow();
  const lk = useLookups();
  const filters = useInsightFilters();
  const query = useQuery(queries.overview(persona.id, filters.query));
  const firstName = persona.name.split(" ")[0];
  const where = filters.cityId ? lk.city(filters.cityId) : "all cities";
  const report = query.data;
  return (
    <>
      <InsightHeader
        title={`${greeting(new Date(now).getHours())}, ${firstName}`}
        description={
          !report
            ? `How things are going in ${where}.`
            : isEmpty(report)
              ? `Nothing has happened in ${where} yet. These numbers fill in as inquiries and jobs come in.`
              : report.waiting.late > 0
                ? `${report.waiting.late} ${report.waiting.late === 1 ? "person has" : "people have"} waited more than ${TARGET_MIN} minutes for a reply in ${where}. Start there.`
                : `Everyone in ${where} has heard back within ${TARGET_MIN} minutes. Numbers below are for the ${filters.period.label}.`
        }
        actions={<LiveIndicator className="xl:hidden" />}
        filters={<FilterBar filters={filters} />}
      />
      <QueryView query={query} what="your dashboard" loading={<DashboardSkeleton />} empty={null}>
        {(r) => <Bento report={r} filters={filters} updating={query.isPlaceholderData} />}
      </QueryView>
    </>
  );
}

export default function DashboardRoute() {
  return (
    <InsightGate>
      <OverviewScreen />
    </InsightGate>
  );
}
