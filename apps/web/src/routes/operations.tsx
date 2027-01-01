import { ratio, type OperationsReport } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { CalendarX2, Clock, Download, HardHat, Info, Timer } from "lucide-react";
import { queries } from "@/api/queries";
import { Card } from "@/components/dashboard/card";
import { CrewRows, downloadCrewCsv } from "@/components/dashboard/crew-card";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { InsightGate, InsightHeader, Note } from "@/components/dashboard/insight-page";
import { Count, KpiTile, NoValue } from "@/components/dashboard/kpi-tile";
import { Bar, type Column, Figure, ReportTable } from "@/components/dashboard/report-table";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { percentOr } from "@/lib/insight-words";
import { useLookups } from "@/lib/lookups";
import { useSession } from "@/lib/session";
import { useInsightFilters } from "@/lib/use-insight-filters";
import { cn } from "@/lib/utils";

type CityRow = OperationsReport["byCity"][number] & { name: string };

const share = (part: number, whole: number) => {
  const r = ratio(part, whole);
  return <Figure main={percentOr(r, "No data")} sub={whole ? `${part} of ${whole}` : null} />;
};

const CITY_COLUMNS: Column<CityRow>[] = [
  { key: "name", header: "City", width: "24%", cell: (r) => <span className="font-medium">{r.name}</span>, sort: (r) => r.name, csv: (r) => [r.name] },
  {
    key: "ontime",
    header: "On time",
    width: "28%",
    cell: (r) => (
      <span data-wide className="grid gap-1.5">
        <span className="flex justify-between gap-2">
          <span>{percentOr(ratio(r.jobsStartedOnTime, r.jobsStarted), "None started")}</span>
          {r.jobsStarted ? <span className="text-xs text-muted-foreground">{`${r.jobsStartedOnTime} of ${r.jobsStarted}`}</span> : null}
        </span>
        <Bar share={ratio(r.jobsStartedOnTime, r.jobsStarted) ?? 0} />
      </span>
    ),
    sort: (r) => ratio(r.jobsStartedOnTime, r.jobsStarted),
    csv: (r) => [r.jobsStarted, r.jobsStartedOnTime],
    csvHeader: ["Jobs started", "Started on time"],
  },
  { key: "cancelled", header: "Cancelled", align: "right", cell: (r) => share(r.jobsCancelled, r.jobsPlanned), sort: (r) => ratio(r.jobsCancelled, r.jobsPlanned), csv: (r) => [r.jobsPlanned, r.jobsCancelled], csvHeader: ["Jobs planned", "Cancelled"] },
  { key: "late", header: "Late replies", align: "right", cell: (r) => share(r.slaBreaches, r.leads), sort: (r) => ratio(r.slaBreaches, r.leads), csv: (r) => [r.leads, r.slaBreaches], csvHeader: ["People who asked", "Replied late"] },
];

function Report({ report, label, serviceOn, updating }: { report: OperationsReport; label: string; serviceOn: boolean; updating: boolean }) {
  const lk = useLookups();
  const onTime = ratio(report.jobsStartedOnTime, report.jobsStarted);
  const cities = report.byCity.map((c) => ({ ...c, name: lk.city(c.cityId) }));
  return (
    <div aria-busy={updating} className={cn("grid gap-4 transition-opacity duration-(--duration-base)", updating && "opacity-60")}>
      <dl className="grid gap-4 sm:grid-cols-3">
        <KpiTile
          highlight
          label="Started on time"
          icon={Clock}
          info="Of the jobs planned in this period that have started, how many started no more than 15 minutes after the planned time. Higher is better."
          value={onTime === null ? <NoValue /> : percentOr(onTime)}
          context={onTime === null ? "No job has started in this period" : `${report.jobsStartedOnTime} of ${report.jobsStarted} jobs started`}
          to="/jobs"
          linkLabel="see the jobs"
        />
        <KpiTile
          label="Jobs cancelled"
          icon={CalendarX2}
          info="Jobs planned to start in this period that were cancelled. Lower is better."
          value={report.jobsPlanned === 0 ? <NoValue /> : <Count value={report.jobsCancelled} />}
          context={report.jobsPlanned === 0 ? "No jobs planned in this period" : `${percentOr(ratio(report.jobsCancelled, report.jobsPlanned))} of ${report.jobsPlanned} planned`}
          to="/jobs"
          linkLabel="see the jobs"
        />
        <KpiTile
          label="Late first replies"
          icon={Timer}
          info="People who asked in this period and did not get a reply before the deadline, including anyone still waiting past it. Lower is better."
          value={report.leads === 0 ? <NoValue /> : <Count value={report.slaBreaches} />}
          context={report.leads === 0 ? "Nobody asked in this period" : `${percentOr(ratio(report.slaBreaches, report.leads))} of ${report.leads} who asked`}
          to="/leads?seg=overdue"
          linkLabel="see who is waiting"
        />
      </dl>
      <Card labelledBy="ops-cities" title="City by city" description={`Jobs planned and people who asked, in the ${label}.`}>
        <ReportTable caption="Jobs and replies by city" columns={CITY_COLUMNS} rows={cities} rowKey={(r) => r.cityId} initialSort={{ key: "ontime", desc: true }} csvName={`jobs-by-city-${report.period.from}-to-${report.period.to}.csv`} />
      </Card>
      <Card
        labelledBy="ops-crew"
        title="How busy each person is"
        info="Hours of cleaning booked in this period, out of the hours they work, less approved time off. Over 100% means more work than hours."
        description="Busiest first."
        action={
          <Button variant="outline" size="sm" className="h-9 rounded-full px-3.5" disabled={report.crew.length === 0} onClick={() => downloadCrewCsv(`team-${report.period.from}-to-${report.period.to}.csv`, report.crew)}>
            <Download aria-hidden />
            Download CSV<span className="sr-only"> of how busy each person is</span>
          </Button>
        }
      >
        {serviceOn ? <Note icon={<Info aria-hidden />}>These hours count every service, not only the one chosen above: a person is busy whatever the cleaning is.</Note> : null}
        {report.crew.length === 0 ? (
          <EmptyState size="panel" icon={HardHat} title="No one on the team yet" description="Add your cleaners and partner teams to see how busy each person is." action={<LinkButton to="/staff">Go to team</LinkButton>} />
        ) : (
          <div className="[&_.crew-list]:lg:grid-cols-2">
            <CrewRows crew={report.crew} />
          </div>
        )}
      </Card>
    </div>
  );
}

function OperationsScreen() {
  const { persona } = useSession();
  const filters = useInsightFilters();
  const query = useQuery(queries.operations(persona.id, filters.query));
  return (
    <>
      <InsightHeader title="Jobs and crew" description={`Whether cleanings start on time, what got cancelled and how busy the team is, in the ${filters.period.label}.`} filters={<FilterBar filters={filters} />} />
      <QueryView
        query={query}
        what="jobs and crew"
        loading={
          <div role="status" className="grid gap-4">
            <span className="sr-only">Loading jobs and crew</span>
            <div className="grid gap-4 sm:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-40 rounded-(--radius-card-size) bg-(--glass-bg-strong)" />
              ))}
            </div>
            <Skeleton className="h-72 rounded-(--radius-card-size) bg-(--glass-bg-strong)" />
          </div>
        }
        empty={null}
      >
        {(r) => <Report report={r} label={filters.period.label} serviceOn={!!filters.serviceId} updating={query.isPlaceholderData} />}
      </QueryView>
    </>
  );
}

export default function OperationsRoute() {
  return (
    <InsightGate>
      <OperationsScreen />
    </InsightGate>
  );
}
