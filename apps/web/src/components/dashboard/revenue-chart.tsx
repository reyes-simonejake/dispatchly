import { useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Bar, BarChart, CartesianGrid, Cell, type MouseHandlerDataParam, ReferenceLine, XAxis, YAxis } from "recharts";
import { periodInstants, type InsightOverview } from "@dispatchly/shared";
import { SwitchPanel } from "@/components/common/switch-panel";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { formatMoney, formatMoneyWhole, formatMoneyAxis, moneyForCsv } from "@/lib/format";
import { addDays, dayLabel } from "@/lib/insight-period";
import { cn } from "@/lib/utils";
import { ChartEmpty } from "@/components/states/states";
import { LinkButton } from "@/components/link-button";
import { Card } from "./card";
import { type Column, ReportTable } from "./report-table";

const weekConfig = {
  paidMinor: { label: "Paid", color: "var(--foreground)" },
  unpaidMinor: { label: "Not paid yet", color: "var(--primary)" },
} satisfies ChartConfig;
type Series = keyof typeof weekConfig;

const axisMoney = (v: number) => formatMoneyAxis(v);
const motionOk = typeof window === "undefined" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface WeekRow {
  weekStart: string;
  label: string;
  range: string;
  from: string;
  to: string;
  paidMinor: number;
  unpaidMinor: number;
  jobs: number;
}

/** Only the days inside the period count, so the first and last week may be part weeks. */
function weekRows(report: InsightOverview): WeekRow[] {
  return report.byWeek.map((w) => {
    const first = w.weekStart < report.period.from ? report.period.from : w.weekStart;
    const sunday = addDays(w.weekStart, 6);
    const last = sunday > report.period.to ? report.period.to : sunday;
    const { gte, lt } = periodInstants(first, last);
    return {
      weekStart: w.weekStart,
      label: dayLabel(first),
      range: first === last ? dayLabel(first) : `${dayLabel(first)} to ${dayLabel(last)}`,
      from: gte,
      to: lt,
      paidMinor: w.collectedMinor,
      unpaidMinor: w.revenueMinor - w.collectedMinor,
      jobs: w.jobsCompleted,
    };
  });
}

/**
 * One focus model for mouse and keyboard: hovering a bar or arrowing to it makes it
 * "active" (crosshair, highlight, readout); click or Enter opens what it stands for.
 */
function useBarFocus(count: number, onOpen: (index: number) => void) {
  const [active, setActive] = useState<number | null>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    if (count === 0) return;
    const i = active ?? -1;
    const keys: Record<string, () => number | null> = {
      ArrowRight: () => Math.min(count - 1, i + 1),
      ArrowDown: () => Math.min(count - 1, i + 1),
      ArrowLeft: () => (i < 0 ? count - 1 : Math.max(0, i - 1)),
      ArrowUp: () => (i < 0 ? count - 1 : Math.max(0, i - 1)),
      Home: () => 0,
      End: () => count - 1,
      Escape: () => null,
    };
    const move = keys[e.key];
    if (move) {
      e.preventDefault();
      setActive(move());
    } else if ((e.key === "Enter" || e.key === " ") && active !== null) {
      e.preventDefault();
      onOpen(active);
    }
  };
  const indexOf = (s: MouseHandlerDataParam) => (s.activeTooltipIndex === undefined || s.activeTooltipIndex === null ? null : Number(s.activeTooltipIndex));
  return {
    active,
    container: { tabIndex: 0, onKeyDown, onBlur: () => setActive(null) },
    chart: {
      onMouseMove: (s: MouseHandlerDataParam) => setActive(indexOf(s)),
      onMouseLeave: () => setActive(null),
      onClick: (s: MouseHandlerDataParam) => {
        const i = indexOf(s);
        if (i !== null) onOpen(i);
      },
    },
  };
}

/** The line above each chart: what the active bar says, or how to use the chart. Read out politely. */
function Readout({ children, hint }: { children: ReactNode; hint: string }) {
  return (
    <p aria-live="polite" className="min-h-5 truncate text-xs text-muted-foreground">
      {children ?? hint}
    </p>
  );
}

function TooltipCard({ title, rows, total, footer }: { title: string; rows: Array<{ label: string; value: number; swatch: string }>; total?: number; footer: string }) {
  return (
    <div className="grid min-w-52 gap-2 rounded-xl border border-border bg-(--glass-bg-strong) p-3 text-xs shadow-(--glass-shadow) backdrop-blur-(--glass-blur)">
      <p className="font-medium">{title}</p>
      <dl className="grid gap-1.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center gap-2">
            <span aria-hidden className={cn("size-2.5 rounded-[3px]", r.swatch)} />
            <dt className="flex-1 text-muted-foreground">{r.label}</dt>
            <dd className="nums">{formatMoney(r.value)}</dd>
          </div>
        ))}
        {total === undefined ? null : (
          <div className="flex items-center gap-2 border-t border-border pt-1.5">
            <dt className="flex-1 font-medium">Total</dt>
            <dd className="font-medium nums">{formatMoney(total)}</dd>
          </div>
        )}
      </dl>
      <p className="text-muted-foreground">{footer}</p>
    </div>
  );
}

function LegendToggle({ series, hidden, onToggle }: { series: Series; hidden: boolean; onToggle: () => void }) {
  const swatch = series === "paidMinor" ? "bg-foreground" : "hatch-accent";
  return (
    <button
      type="button"
      aria-pressed={!hidden}
      onClick={onToggle}
      className="inline-flex h-7 items-center gap-1.5 rounded-full pointer-coarse:h-11 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:text-foreground"
    >
      <span aria-hidden className={cn("size-2.5 rounded-[3px] transition-opacity", hidden ? "border border-foreground/50 bg-transparent" : swatch)} />
      {weekConfig[series].label}
      <span className="sr-only">{hidden ? ", hidden" : ", shown"}</span>
    </button>
  );
}

function WeekChart({ rows }: { rows: WeekRow[] }) {
  const navigate = useNavigate();
  const [hidden, setHidden] = useState<Record<Series, boolean>>({ paidMinor: false, unpaidMinor: false });
  const open = (i: number) => {
    const r = rows[i];
    if (r) void navigate(`/jobs?seg=done&from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}`);
  };
  const focus = useBarFocus(rows.length, open);
  const totalOf = (r: WeekRow) => (hidden.paidMinor ? 0 : r.paidMinor) + (hidden.unpaidMinor ? 0 : r.unpaidMinor);
  const activeRow = focus.active === null ? undefined : rows[focus.active];
  const toggle = (s: Series) =>
    setHidden((h) => {
      const next = { ...h, [s]: !h[s] };
      // Never hide both: hiding the last one shows the other instead.
      return next.paidMinor && next.unpaidMinor ? { paidMinor: s === "unpaidMinor", unpaidMinor: s === "paidMinor" } : next;
    });
  const fade = (i: number) => (focus.active === null || focus.active === i ? 1 : 0.4);
  return (
    <div className="flex flex-1 flex-col gap-3 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium">Per week</span>
        <div role="group" aria-label="Show or hide" className="flex items-center gap-1">
          <LegendToggle series="paidMinor" hidden={hidden.paidMinor} onToggle={() => toggle("paidMinor")} />
          <LegendToggle series="unpaidMinor" hidden={hidden.unpaidMinor} onToggle={() => toggle("unpaidMinor")} />
        </div>
      </div>
      <Readout hint="Click a week, or use the arrow keys and Enter.">
        {activeRow ? (
          <>
            <span className="font-medium text-foreground">{activeRow.range}</span>: {formatMoney(activeRow.paidMinor)} paid, {formatMoney(activeRow.unpaidMinor)} not paid yet. Enter to see these jobs.
          </>
        ) : null}
      </Readout>
      <ChartContainer
        config={weekConfig}
        role="group"
        aria-label={`Money per week, ${rows.length} weeks. Use the arrow keys to move between weeks and Enter to open one.`}
        className="aspect-auto min-h-56 w-full flex-1 cursor-pointer rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        {...focus.container}
      >
        <BarChart data={rows} margin={{ top: 4, right: 0, left: 0, bottom: 0 }} barCategoryGap="28%" accessibilityLayer={false} {...focus.chart}>
          <defs>
            <pattern id="hatch-unpaid" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="var(--primary)" />
              <rect width="1.5" height="6" fill="#111111" fillOpacity={0.28} />
            </pattern>
          </defs>
          <CartesianGrid vertical={false} strokeDasharray="0" stroke="var(--border)" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} fontSize={11} />
          <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={axisMoney} fontSize={11} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", radius: 8 }}
            content={({ active, payload }) => {
              const r = payload?.[0]?.payload as WeekRow | undefined;
              if (!active || !r) return null;
              return (
                <TooltipCard
                  title={`Week of ${r.range}`}
                  rows={[
                    ...(hidden.paidMinor ? [] : [{ label: "Paid", value: r.paidMinor, swatch: "bg-foreground" }]),
                    ...(hidden.unpaidMinor ? [] : [{ label: "Not paid yet", value: r.unpaidMinor, swatch: "hatch-accent" }]),
                  ]}
                  total={hidden.paidMinor || hidden.unpaidMinor ? undefined : r.paidMinor + r.unpaidMinor}
                  footer="Click to see these jobs"
                />
              );
            }}
          />
          {activeRow ? (
            <ReferenceLine
              y={totalOf(activeRow)}
              stroke="var(--foreground)"
              strokeOpacity={0.55}
              strokeDasharray="4 4"
              label={{ value: axisMoney(totalOf(activeRow)), position: "insideTopRight", fontSize: 11, fill: "var(--foreground)" }}
            />
          ) : null}
          <Bar dataKey="paidMinor" stackId="r" hide={hidden.paidMinor} fill="var(--color-paidMinor)" radius={hidden.unpaidMinor ? [4, 4, 4, 4] : [0, 0, 4, 4]} stroke="var(--row-bg)" strokeWidth={2} isAnimationActive={motionOk} animationDuration={500} animationEasing="ease-out">
            {rows.map((r, i) => (
              <Cell key={r.weekStart} fillOpacity={fade(i)} />
            ))}
          </Bar>
          <Bar dataKey="unpaidMinor" stackId="r" hide={hidden.unpaidMinor} fill="url(#hatch-unpaid)" radius={hidden.paidMinor ? [4, 4, 4, 4] : [4, 4, 0, 0]} stroke="var(--row-bg)" strokeWidth={2} isAnimationActive={motionOk} animationDuration={500} animationEasing="ease-out">
            {rows.map((r, i) => (
              <Cell key={r.weekStart} fillOpacity={fade(i)} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

const WEEK_COLUMNS: Column<WeekRow>[] = [
  { key: "week", header: "Week", width: "31%", cell: (r) => r.range, sort: (r) => r.weekStart, csv: (r) => [r.weekStart, r.range], csvHeader: ["Week starting (Monday)", "Days counted"] },
  { key: "jobs", header: "Jobs", align: "right", width: "15%", cell: (r) => r.jobs, sort: (r) => r.jobs, csv: (r) => [r.jobs] },
  { key: "paid", header: "Paid", align: "right", width: "27%", cell: (r) => formatMoneyWhole(r.paidMinor), sort: (r) => r.paidMinor, csv: (r) => [moneyForCsv(r.paidMinor)], csvHeader: ["Paid (PHP)"] },
  {
    key: "unpaid",
    header: "Not paid",
    align: "right",
    width: "27%",
    cell: (r) => formatMoneyWhole(r.unpaidMinor),
    sort: (r) => r.unpaidMinor,
    csv: (r) => [moneyForCsv(r.unpaidMinor), moneyForCsv(r.paidMinor + r.unpaidMinor)],
    csvHeader: ["Not paid yet (PHP)", "Earned (PHP)"],
  },
];

export function RevenueChartCard({ report, periodLabel }: { report: InsightOverview; periodLabel: string }) {
  // Tabs live in the URL so a shared link opens the same view.
  const [params, setParams] = useSearchParams();
  const view = params.get("revenue") === "table" ? "table" : "week";
  const rows = weekRows(report);
  const hasMoney = rows.some((w) => w.paidMinor + w.unpaidMinor > 0);
  const setView = (v: "week" | "table") => setParams((p) => (v === "week" ? p.delete("revenue") : p.set("revenue", v), p), { replace: true });
  return (
    <Card
      labelledBy="revenue-chart"
      title="Money coming in"
      info="What finished jobs were worth, before VAT, on the day they were finished. Dark is money already paid; striped lime is not paid yet. Taller bars are better. Click a bar to see its jobs."
      description={`Week by week, ${periodLabel}.`}
      className="h-full"
      action={
        <SegmentTabs
          label="Show money as"
          value={view}
          onChange={(v) => setView(v as "week" | "table")}
          segments={[
            { value: "week", label: "Chart" },
            { value: "table", label: "Table" },
          ]}
        />
      }
    >
      <SwitchPanel value={view} order={["week", "table"]} animateHeight={false} className="flex flex-1 flex-col">
        {view === "table" ? (
          <ReportTable dense caption="Money by week" columns={WEEK_COLUMNS} rows={rows} rowKey={(r) => r.weekStart} csvName={`money-by-week-${report.period.from}-to-${report.period.to}.csv`} />
        ) : !hasMoney ? (
          <ChartEmpty title="No money yet" description="Bars appear once a job is finished in this period." action={<LinkButton to="/jobs" variant="outline" size="sm">See jobs</LinkButton>} />
        ) : (
          <WeekChart rows={rows} />
        )}
      </SwitchPanel>
    </Card>
  );
}
