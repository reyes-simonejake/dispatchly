import { ratio, type InsightOverview, type InsightResults } from "@dispatchly/shared";
import { Link, useSearchParams } from "react-router";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { formatDuration, formatMoneyWhole, moneyForCsv } from "@/lib/format";
import { percentOr } from "@/lib/insight-words";
import type { Lookups } from "@/lib/lookups";
import { patchFilters } from "@/lib/filter-params";
import { Card } from "./card";
import { Bar, type Column, Figure, ReportTable } from "./report-table";

type Row = InsightResults & { id: string; name: string };

function columns(kind: "city" | "service", top: number, search: string): Column<Row>[] {
  return [
    {
      key: "name",
      header: kind === "city" ? "City" : "Service",
      width: "20%",
      cell: (r) => (
        <Link
          to={{ search: patchFilters(search, { [kind]: r.id }).toString() }}
          className="rounded-sm font-medium underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {r.name}
          <span className="sr-only">: show only this {kind}</span>
        </Link>
      ),
      sort: (r) => r.name,
      csv: (r) => [r.name],
    },
    {
      key: "money",
      header: "Money earned",
      width: "32%",
      cell: (r) => (
        <span data-wide className="grid gap-1.5">
          <span>{formatMoneyWhole(r.revenueMinor)}</span>
          <Bar share={top ? r.revenueMinor / top : 0} tone={r.revenueMinor === top && top > 0 ? "lime" : "ink"} />
        </span>
      ),
      sort: (r) => r.revenueMinor,
      csv: (r) => [moneyForCsv(r.revenueMinor), moneyForCsv(r.collectedMinor)],
      csvHeader: ["Money earned (PHP)", "Paid so far (PHP)"],
    },
    { key: "jobs", header: "Jobs finished", align: "right", cell: (r) => r.jobsCompleted, sort: (r) => r.jobsCompleted, csv: (r) => [r.jobsCompleted] },
    {
      key: "booked",
      header: "Booked",
      align: "right",
      cell: (r) => <Figure main={percentOr(ratio(r.booked, r.leads))} sub={`${r.booked} of ${r.leads} asked`} />,
      sort: (r) => ratio(r.booked, r.leads),
      csv: (r) => [r.leads, r.booked],
      csvHeader: ["People who asked", "Booked"],
    },
    {
      key: "reply",
      header: "First reply",
      align: "right",
      cell: (r) => (r.medianFirstResponseMinutes === null ? <span className="text-muted-foreground">No replies</span> : formatDuration(r.medianFirstResponseMinutes)),
      sort: (r) => r.medianFirstResponseMinutes,
      csv: (r) => [r.medianFirstResponseMinutes],
      csvHeader: ["Typical first reply (minutes)"],
    },
  ];
}

/** Cities side by side, or services side by side, for the period and filters on screen. */
export function CompareCard({ report, lk, periodLabel }: { report: InsightOverview; lk: Lookups; periodLabel: string }) {
  const [params, setParams] = useSearchParams();
  // With only one city in view there is nothing to compare cities with.
  const both = report.byCity.length > 1;
  const kind = params.get("compare") === "service" || !both ? "service" : "city";
  const rows: Row[] =
    kind === "city" ? report.byCity.map((r) => ({ ...r, id: r.cityId, name: lk.city(r.cityId) })) : report.byService.map((r) => ({ ...r, id: r.serviceId, name: lk.service(r.serviceId) }));
  const top = Math.max(0, ...rows.map((r) => r.revenueMinor));
  const best = rows.find((r) => r.revenueMinor === top && top > 0);
  return (
    <Card
      labelledBy="compare"
      title={kind === "city" ? "Compare cities" : "Compare services"}
      info="Money earned is what finished jobs were worth, before VAT. Booked counts the people who asked in this period and have booked since, so recent ones can still go up."
      description={best ? `${best.name} earned the most in the ${periodLabel}.` : `Nothing earned in the ${periodLabel} yet.`}
      action={
        both ? (
          <SegmentTabs
            label="Compare by"
            value={kind}
            onChange={(v) => setParams((p) => (v === "city" ? p.delete("compare") : p.set("compare", v), p), { replace: true })}
            segments={[
              { value: "city", label: "By city" },
              { value: "service", label: "By service" },
            ]}
          />
        ) : undefined
      }
    >
      <ReportTable
        key={kind}
        caption={kind === "city" ? "Cities compared" : "Services compared"}
        columns={columns(kind, top, params.toString())}
        rows={rows}
        rowKey={(r) => r.id}
        initialSort={{ key: "money", desc: true }}
        csvName={`${kind === "city" ? "cities" : "services"}-${report.period.from}-to-${report.period.to}.csv`}
      />
    </Card>
  );
}
