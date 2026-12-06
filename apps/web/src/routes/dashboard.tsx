import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, LayoutDashboard } from "lucide-react";
import type { ReactNode } from "react";
import { queries } from "@/api/queries";
import type { DashboardSummary } from "@/api/types";
import { EmptyState, LoadingState, QueryView } from "@/components/states/states";
import { formatMoneyKpi } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { LinkButton } from "@/components/link-button";
import { RouteGate } from "./route-gate";

/** Big, light number; the unit is small and muted (DESIGN-DIRECTION §4). */
function Kpi({ label, value, unit, unitBefore, note }: { label: string; value: string; unit?: string; unitBefore?: boolean; note?: ReactNode }) {
  const u = unit ? <span className="text-[0.6em] text-muted-foreground">{unit}</span> : null;
  return (
    <div className="surface-card flex flex-col gap-3 p-5 sm:p-6">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-kpi font-normal tracking-tight tabular-nums">
        {unitBefore ? u : null}
        {value}
        {unitBefore ? null : u ? <> {u}</> : null}
      </dd>
      {note ? <dd className="text-xs">{note}</dd> : null}
    </div>
  );
}

function splitMoney(minor: number): { symbol: string; amount: string } {
  const formatted = formatMoneyKpi(minor);
  const match = /^([^\d-]*)(.*)$/.exec(formatted);
  return { symbol: match?.[1] ?? "", amount: match?.[2] ?? formatted };
}

const isEmpty = (s: DashboardSummary) =>
  s.revenueMinor === 0 && s.jobsCompleted === 0 && s.openLeads === 0 && s.medianFirstResponseMinutes === null;

function greeting(hour: number) {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function DashboardScreen() {
  const { persona } = useSession();
  const now = useNow();
  const query = useQuery(queries.dashboard(persona.id));
  const reference = useQuery(queries.reference(persona.id));
  const scope = persona.cityId === null ? "All cities" : (reference.data?.cities.find((c) => c.id === persona.cityId)?.name ?? "Your city");
  const firstName = persona.name.split(" ")[0];

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-h1 font-medium tracking-tight">
            {greeting(new Date(now).getHours())}, {firstName}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {query.data
              ? query.data.leadsBreachingSla > 0
                ? `${query.data.leadsBreachingSla} ${query.data.leadsBreachingSla === 1 ? "lead is" : "leads are"} waiting past the first-reply time.`
                : "Every open lead is inside its first-reply time."
              : "Loading the latest figures."}
          </p>
        </div>
        {/* Filters arrive in Phase 5; these pills show the current scope. */}
        <div className="flex gap-2" aria-label="Current view">
          <span className="inline-flex h-10 items-center rounded-full bg-card px-4 text-sm">{scope}</span>
          <span className="inline-flex h-10 items-center rounded-full bg-card px-4 text-sm">{query.data?.periodLabel ?? "Last 30 days"}</span>
        </div>
      </header>
      <QueryView
        query={query}
        what="the dashboard"
        isEmpty={isEmpty}
        loading={<LoadingState rows={2} label="Loading dashboard" />}
        empty={
          <EmptyState
            icon={LayoutDashboard}
            title="Nothing to report yet"
            description="Figures appear here once leads come in and jobs are completed in this period."
            action={<LinkButton to="/leads">Open the lead inbox</LinkButton>}
          />
        }
      >
        {(s) => {
          const revenue = splitMoney(s.revenueMinor);
          return (
            <section aria-label="Summary" className="flex flex-col gap-4">
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Kpi label="Revenue" unit={revenue.symbol} unitBefore value={revenue.amount} note={<span className="text-muted-foreground">Completed and paid jobs</span>} />
                <Kpi label="Jobs completed" value={String(s.jobsCompleted)} unit="jobs" />
                <Kpi
                  label="Open leads"
                  value={String(s.openLeads)}
                  note={
                    s.leadsBreachingSla > 0 ? (
                      <span className="inline-flex h-6 items-center gap-1 rounded-full bg-primary px-2.5 font-medium text-primary-foreground">
                        <AlertCircle className="size-3.5" aria-hidden />
                        {s.leadsBreachingSla} past first-reply time
                      </span>
                    ) : (
                      <span className="inline-flex h-6 items-center gap-1 rounded-full bg-secondary px-2.5 font-medium text-muted-foreground">
                        <CheckCircle2 className="size-3.5" aria-hidden />
                        All within first-reply time
                      </span>
                    )
                  }
                />
                {s.medianFirstResponseMinutes === null ? (
                  <Kpi label="Median first reply" value="No replies yet" />
                ) : (
                  <Kpi label="Median first reply" value={String(s.medianFirstResponseMinutes)} unit="min" />
                )}
              </dl>
              <p className="text-sm text-muted-foreground">
                Charts by city, service and campaign, and the needs-attention list, arrive with the Phase 5 dashboards.
              </p>
            </section>
          );
        }}
      </QueryView>
    </>
  );
}

export default function DashboardRoute() {
  return (
    <RouteGate routeId="dashboard">
      <DashboardScreen />
    </RouteGate>
  );
}
