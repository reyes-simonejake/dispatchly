import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, Banknote, BriefcaseBusiness, CalendarCheck2, HardHat, Inbox, Timer } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { queries } from "@/api/queries";
import type { DashboardSummary, Lead, PeriodValue } from "@/api/types";
import { Card } from "@/components/dashboard/card";
import { RANGE_OPTIONS, useDashboardRange } from "@/components/dashboard/range";
import { RevenueChartCard } from "@/components/dashboard/revenue-chart";
import { AnimatedNumber } from "@/components/common/animated-number";
import { InfoTip } from "@/components/common/info-tip";
import { LiveIndicator } from "@/components/common/live-indicator";
import { PersonAvatar } from "@/components/common/person-avatar";
import { SwitchPanel } from "@/components/common/switch-panel";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { LinkButton } from "@/components/link-button";
import { PageHeader } from "@/components/page-header";
import { EmptyState, QueryView } from "@/components/states/states";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoneyWhole, formatPercent } from "@/lib/format";
import { type Lookups, useLookups } from "@/lib/lookups";
import { useScope, useSession } from "@/lib/session";
import { useNeedsYou } from "@/lib/use-needs-you";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { LeadSourcesTable, NeedsAttentionTable } from "./needs-attention";
import { RouteGate } from "./route-gate";

const TARGET_MIN = 15;

/** "₱" small and muted, then the figure: the reference's money style. Counts up on change. */
function BigMoney({ minor, className }: { minor: number; className?: string }) {
  return (
    <AnimatedNumber
      value={minor}
      className={className}
      format={(n) => {
        const text = formatMoneyWhole(Math.round(n));
        return (
          <>
            <span className="mr-0.5 align-[0.3em] text-[0.55em] opacity-60">{text.slice(0, 1)}</span>
            {text.slice(1)}
          </>
        );
      }}
      label={formatMoneyWhole(minor)}
    />
  );
}

/**
 * Change vs the previous period, said as better or worse, not just up or down:
 * a revenue drop and a reply-time rise are both "worse". Better = ink on grey,
 * worse = accent text on accent wash; arrow + words, never colour alone.
 */
function Delta({ value, lowerIsBetter = false, previousLabel }: { value: PeriodValue | { current: number | null; previous: number | null }; lowerIsBetter?: boolean; previousLabel: string }) {
  const { current, previous } = value;
  if (current === null || previous === null || previous === 0) return <span className="text-xs text-muted-foreground">Nothing to compare yet</span>;
  const change = (current - previous) / Math.abs(previous);
  if (Math.abs(change) < 0.005) return <span className="text-xs text-muted-foreground">Same as {previousLabel}</span>;
  const up = change > 0;
  const better = lowerIsBetter ? !up : up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span
        className={cn(
          "inline-flex h-6 shrink-0 items-center gap-1 rounded-full pr-2.5 pl-1.5 font-medium nums [&_svg]:size-3.5",
          better ? "bg-secondary text-foreground" : "bg-accent-soft text-foreground",
        )}
      >
        <Icon aria-hidden />
        <span className="sr-only">{up ? "Up" : "Down"} </span>
        {formatPercent(Math.abs(change))} {better ? "better" : "worse"}
      </span>
      <span className="text-muted-foreground">than {previousLabel}</span>
    </span>
  );
}

/** Label (+ ⓘ) → number → one line of context → change. No empty band between them. */
/**
 * A KPI tile is also the way into the list behind it: the whole tile is one link
 * (a stretched ::after), the ⓘ sits above it, and the tile lifts slightly on hover/focus (no arrow).
 */
function KpiTile({ label, info, icon: Icon, value, context, delta, highlight = false, to, linkLabel }: { label: string; info: ReactNode; icon: ComponentType<{ className?: string }>; value: ReactNode; context: ReactNode; delta: ReactNode; highlight?: boolean; to: string; linkLabel: string }) {
  return (
    <div className="group/kpi @container surface-card relative flex min-w-0 flex-col justify-between gap-4 p-5 transition-[translate,box-shadow] duration-(--duration-base) ease-(--ease-out-soft) has-[a:hover]:-translate-y-0.5 has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50 motion-reduce:transition-none motion-reduce:has-[a:hover]:translate-y-0">
      <dt className="pointer-events-none flex items-center gap-2.5 [&_button]:pointer-events-auto [&_button]:relative [&_button]:z-10">
        <span aria-hidden className={cn("hidden size-8 shrink-0 place-items-center rounded-full @[12rem]:grid [&_svg]:block [&_svg]:size-4", highlight ? "bg-primary text-primary-foreground" : "bg-muted")}>
          <Icon />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{label}</span>
        <InfoTip label={label}>{info}</InfoTip>
      </dt>
      <dd className="pointer-events-none grid gap-2">
        <Link to={to} className="pointer-events-auto absolute inset-0 z-0 rounded-[inherit] outline-none" aria-label={`${label}: ${linkLabel}`} />
        <span className="text-[2rem] leading-none tracking-[-0.02em] whitespace-nowrap">{value}</span>
        <span className="truncate text-xs text-muted-foreground">{context}</span>
        <span className="mt-1.5">{delta}</span>
      </dd>
    </div>
  );
}

/** A KPI value that does not exist yet: a muted dash that reads "No data yet", never 0, NaN or a misleading 0%. */
function NoValue() {
  return (
    <span role="img" aria-label="No data yet" className="text-muted-foreground/70">
      —
    </span>
  );
}

/** The lead inbox at a glance: how many wait, how many are late, which city, one action. */
function OpenLeadsCard({ summary, lk }: { summary: DashboardSummary; lk: Lookups }) {
  const scope = useScope();
  const now = useNow();
  const leads = useQuery(queries.demoLeads(scope));
  const open = (leads.data ?? []).filter((l: Lead) => l.status === "NEW" || l.status === "ASSIGNED");
  const late = summary.leadsBreachingSla;
  const cities = lk.cities
    .map((c) => {
      const mine = open.filter((l) => l.cityId === c.id);
      return { id: c.id, name: c.name, open: mine.length, late: mine.filter((l) => Date.parse(l.slaDueAt) < now).length };
    })
    .filter((c) => c.open > 0)
    .sort((a, b) => b.late - a.late || b.open - a.open);
  return (
    <Card
      labelledBy="open-leads"
      className="h-full"
      title="People waiting for a reply"
      info={`People who asked about a cleaning and haven’t heard back yet. Try to reply within ${TARGET_MIN} minutes: the faster you reply, the more of them book.`}
    >
      <div className="grid gap-2">
        <p className="flex items-baseline gap-2">
          <AnimatedNumber value={summary.openLeads} format={(n) => String(Math.round(n))} className="text-[2.75rem] leading-none tracking-[-0.02em]" />
          <span className="text-sm text-muted-foreground">{summary.openLeads === 1 ? "person" : "people"} waiting</span>
        </p>
        {late > 0 ? (
          <Status tone="actNow" label={`${late} waited more than ${TARGET_MIN} min`} className="justify-self-start" />
        ) : summary.openLeads === 0 && summary.leadSources.length === 0 ? (
          <Status tone="normal" label="No inquiries yet" />
        ) : (
          <Status tone="done" label={`Everyone heard back within ${TARGET_MIN} min`} />
        )}
      </div>
      <Button asChild variant="ink" className="justify-self-start">
        <Link to={late > 0 ? "/leads?seg=overdue" : "/leads"}>
          <Inbox aria-hidden />
          {late > 0 ? `Reply to the ${late} waiting longest` : "See all inquiries"}
        </Link>
      </Button>
      <div className="grid gap-2">
        <p className="text-xs text-muted-foreground">In each city</p>
        {leads.isPending ? (
          <Skeleton className="h-28 rounded-xl" />
        ) : cities.length === 0 ? (
          <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">{summary.leadSources.length === 0 ? "Inquiries will show here by city as they arrive." : "Nobody is waiting in any city."}</p>
        ) : (
          <ul className="grid gap-1">
            {cities.slice(0, 5).map((c) => (
              <li key={c.id}>
                <Link
                  to={`/leads?q=${encodeURIComponent(c.name)}`}
                  className="flex h-10 items-center gap-3 rounded-lg px-3 text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <span className="text-muted-foreground nums">{c.open} waiting</span>
                  <span className={cn("inline-flex w-16 items-center justify-end gap-1.5 nums", c.late ? "font-medium" : "text-muted-foreground")}>
                    {c.late ? <span aria-hidden className="dot-accent size-2 rounded-full" /> : null}
                    {c.late ? `${c.late} late` : "on time"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function CrewCard({ summary, lk }: { summary: DashboardSummary; lk: Lookups }) {
  const rows = summary.crewUtilisation
    .map((c) => ({ ...c, name: lk.person(c.personId) ?? "Unknown", ratio: c.availableHours ? c.bookedHours / c.availableHours : 0 }))
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, 6);
  return (
    <Card
      labelledBy="crew"
      title="How busy your team is this week"
      info="Hours of cleaning booked for each person this week, out of the hours they work. Over 100% means too much work: move a job to someone else."
      description="Busiest first."
      className="h-full"
      action={
        <Button asChild variant="outline" size="sm" className="shrink-0">
          <Link to="/staff">See your team</Link>
        </Button>
      }
    >
      {rows.length === 0 ? (
        <EmptyState size="panel" icon={HardHat} title="No one on the team yet" description="Add your cleaners and partner teams to see how busy each person is this week." action={<LinkButton to="/staff">Go to team</LinkButton>} />
      ) : (
        <ul className="crew-list grid gap-x-8 gap-y-4">
          {rows.map((r) => (
            <li key={r.personId} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5">
              <PersonAvatar name={r.name} size="md" className="row-span-2" />
              <span className="min-w-0 truncate text-sm">
                {r.name} <span className="text-muted-foreground nums">· {r.bookedHours} of {r.availableHours} h booked</span>
              </span>
              {r.ratio > 1 ? (
                <span className="inline-flex h-5 items-center rounded-full bg-primary px-2 text-xs font-medium text-primary-foreground nums">Too busy · {formatPercent(r.ratio)}</span>
              ) : (
                <span className="text-xs text-muted-foreground nums">{formatPercent(r.ratio)}</span>
              )}
              <span role="img" aria-label={`${r.bookedHours} of ${r.availableHours} hours booked`} className="col-span-2 h-1.5 overflow-hidden rounded-full bg-muted">
                <span className="block h-full origin-left rounded-full bg-foreground transition-transform duration-500 ease-(--ease-out-soft)" style={{ transform: `scaleX(${Math.min(1, r.ratio)})` }} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function BottomCard({ summary }: { summary: DashboardSummary }) {
  const [params, setParams] = useSearchParams();
  const tab = params.get("table") === "sources" ? "sources" : "attention";
  const setTab = (v: "attention" | "sources") => setParams((p) => (v === "attention" ? p.delete("table") : p.set("table", v), p), { replace: true });
  const { items } = useNeedsYou();
  return (
    <Card
      labelledBy="bottom-card"
      title={tab === "attention" ? "Needs you now" : "Where customers found us"}
      count={tab === "attention" && items?.length ? items.length : undefined}
      info={tab === "attention" ? "Your to-do list: people still waiting for a reply, inquiries nobody is looking after yet, and customers who are late paying." : "How people found you: each ad or other way in, how many asked, how many booked, and what the ads cost. The less you pay per booking, the better."}
      description={tab === "attention" ? "Most urgent first." : `${summary.periodLabel[0]?.toUpperCase()}${summary.periodLabel.slice(1)}. The less an ad costs per booking, the better.`}
      className="h-full"
      action={
        <SegmentTabs
          label="Show list"
          className="h-13 w-full sm:h-9 sm:w-auto *:data-[slot=toggle-group-item]:h-11 *:data-[slot=toggle-group-item]:flex-1 sm:*:data-[slot=toggle-group-item]:h-7 sm:*:data-[slot=toggle-group-item]:flex-none"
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
        {tab === "attention" ? <NeedsAttentionTable /> : <LeadSourcesTable rows={summary.leadSources} />}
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
function Bento({ summary, updating = false }: { summary: DashboardSummary; updating?: boolean }) {
  const lk = useLookups();
  const prev = summary.previousPeriodLabel;
  const period = summary.periodLabel.toLowerCase();
  const m = summary.medianFirstResponseMinutes;
  const fresh = isEmpty(summary);
  const noLeads = fresh || (summary.openLeads === 0 && summary.leadToBooking.current === 0 && summary.leadToBooking.previous === null);
  return (
    <div aria-busy={updating} className={cn("bento grid gap-4 transition-opacity duration-(--duration-base)", updating && "opacity-60")}>
      <div className="min-w-0 [grid-area:leads]">
        <OpenLeadsCard summary={summary} lk={lk} />
      </div>
      <div className="@container min-w-0 [grid-area:kpi]">
      <dl className="grid h-full grid-cols-1 gap-4 @sm:grid-cols-2 @[50rem]:grid-cols-4">
        <KpiTile
          highlight
          label="Money earned"
          icon={Banknote}
          info={`What all finished jobs were worth in the ${period}, paid or not. Higher is better. The chip compares it with ${prev}.`}
          value={fresh ? <NoValue /> : <BigMoney minor={summary.revenueMinor.current} />}
          context={fresh ? "Fills in after your first finished job" : "From finished jobs"}
          to="/jobs?seg=done"
          linkLabel="see the finished jobs"
          delta={<Delta value={summary.revenueMinor} previousLabel={prev} />}
        />
        <KpiTile
          label="Jobs finished"
          icon={BriefcaseBusiness}
          info={`How many cleanings your team finished in the ${period}. Higher is better. The chip compares it with ${prev}.`}
          value={fresh ? <NoValue /> : <AnimatedNumber value={summary.jobsCompleted.current} format={(n) => String(Math.round(n))} />}
          context={fresh ? "Counts every cleaning your team finishes" : summary.jobsCompleted.current === 0 ? `None finished in the ${period}` : `In the ${period}`}
          to="/jobs?seg=done"
          linkLabel="see the finished jobs"
          delta={<Delta value={summary.jobsCompleted} previousLabel={prev} />}
        />
        <KpiTile
          label="People who booked"
          icon={CalendarCheck2}
          info={`Out of everyone who asked about a cleaning, how many went on to book. Higher is better. The chip compares it with ${prev}.`}
          value={noLeads ? <NoValue /> : <AnimatedNumber value={summary.leadToBooking.current * 100} format={(n) => `${Math.round(n)}%`} />}
          context={noLeads ? "Shows once people start asking" : "Asked, then booked a job"}
          to="/leads?seg=closed"
          linkLabel="see inquiries that were answered"
          delta={<Delta value={summary.leadToBooking} previousLabel={prev} />}
        />
        <KpiTile
          label="Typical first reply"
          icon={Timer}
          info={`How long a new customer usually waits for your first reply. Aim for under ${TARGET_MIN} minutes; shorter is better. The chip compares it with ${prev}.`}
          value={
            m.current === null ? (
              <NoValue />
            ) : (
              <AnimatedNumber value={m.current} format={(n) => <>{Math.round(n)}<span className="ml-1 text-[0.5em] text-muted-foreground">min</span></>} label={`${m.current} minutes`} />
            )
          }
          context={m.current === null ? "Shows after your first reply" : m.current > TARGET_MIN ? `Slower than the ${TARGET_MIN} min goal` : `Goal: under ${TARGET_MIN} min`}
          to="/leads?seg=overdue"
          linkLabel="see people waiting too long"
          delta={<Delta lowerIsBetter value={m} previousLabel={prev} />}
        />
      </dl>
      </div>
      <div className="min-w-0 [grid-area:chart]">
        <RevenueChartCard summary={summary} lk={lk} />
      </div>
      <div className="min-w-0 [grid-area:table]">
        <BottomCard summary={summary} />
      </div>
      <div className="min-w-0 [grid-area:crew]">
        <CrewCard summary={summary} lk={lk} />
      </div>
    </div>
  );
}

function greeting(hour: number) {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

const isEmpty = (s: DashboardSummary) => s.revenueMinor.current === 0 && s.jobsCompleted.current === 0 && s.openLeads === 0 && s.medianFirstResponseMinutes.current === null;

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

function DashboardScreen() {
  const { persona } = useSession();
  const scope = useScope();
  const now = useNow();
  const lk = useLookups();
  const [range, setRange] = useDashboardRange();
  const query = useQuery(queries.dashboard(scope, range));
  const firstName = persona.name.split(" ")[0];
  const where = scope.cityId ? lk.city(scope.cityId) : "all cities";
  return (
    <>
      <PageHeader
        title={`${greeting(new Date(now).getHours())}, ${firstName}`}
        description={
          query.data
            ? isEmpty(query.data)
              ? `Nothing has happened in ${where} yet. These numbers fill in as inquiries and jobs come in.`
              : query.data.leadsBreachingSla > 0
              ? `${query.data.leadsBreachingSla} ${query.data.leadsBreachingSla === 1 ? "person has" : "people have"} waited more than ${TARGET_MIN} minutes for a reply in ${where}. Start there.`
              : `Everyone in ${where} has heard back within ${TARGET_MIN} minutes. Numbers below are for the ${query.data.periodLabel}.`
            : `How things are going in ${where}.`
        }
        actions={
          <>
            <LiveIndicator className="xl:hidden" />
            <SegmentTabs label="Show numbers for" value={range} onChange={(v) => setRange(v as typeof range)} segments={RANGE_OPTIONS} />
          </>
        }
      />
      <QueryView
        query={query}
        what="your dashboard"
        loading={<DashboardSkeleton />}
        empty={null}
      >
        {(s) => <Bento summary={s} updating={query.isPlaceholderData} />}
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
