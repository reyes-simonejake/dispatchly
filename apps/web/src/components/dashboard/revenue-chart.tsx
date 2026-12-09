import { useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, type MouseHandlerDataParam, ReferenceLine, XAxis, YAxis } from "recharts";
import type { DashboardSummary } from "@/api/types";
import { SwitchPanel } from "@/components/common/switch-panel";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { formatMoney, formatMoneyAxis } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";
import { undoToast } from "@/lib/optimistic";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { ChartEmpty } from "@/components/states/states";
import { LinkButton } from "@/components/link-button";
import { Card } from "./card";

const DAY = 86_400_000;
const weekConfig = {
  paidMinor: { label: "Paid", color: "var(--primary)" },
  unpaidMinor: { label: "Unpaid", color: "var(--chart-2)" },
} satisfies ChartConfig;
const cityConfig = { revenueMinor: { label: "Earned", color: "var(--chart-muted)" } } satisfies ChartConfig;
type Series = keyof typeof weekConfig;

const axisMoney = (v: number) => formatMoneyAxis(v);
const shortDate = new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short", timeZone: "UTC" });
const motionOk = typeof window === "undefined" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface WeekRow {
  label: string;
  range: string;
  from: string;
  to: string;
  paidMinor: number;
  unpaidMinor: number;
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
  const swatch = series === "paidMinor" ? "bg-(image:--primary-gradient)" : "hatch-accent";
  return (
    <button
      type="button"
      aria-pressed={!hidden}
      onClick={onToggle}
      className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:text-foreground"
    >
      <span aria-hidden className={cn("size-2.5 rounded-[3px] transition-opacity", hidden ? "border border-foreground/50 bg-transparent" : swatch)} />
      {weekConfig[series].label}
      <span className="sr-only">{hidden ? ", hidden" : ", shown"}</span>
    </button>
  );
}

function WeekChart({ summary }: { summary: DashboardSummary }) {
  const navigate = useNavigate();
  const [hidden, setHidden] = useState<Record<Series, boolean>>({ paidMinor: false, unpaidMinor: false });
  const rows: WeekRow[] = summary.revenueByWeek.map((w) => {
    const from = Date.parse(w.weekStart) - DAY;
    return {
      ...w,
      label: shortDate.format(new Date(w.weekStart)),
      range: `${shortDate.format(new Date(w.weekStart))} – ${shortDate.format(new Date(from + 7 * DAY))}`,
      from: new Date(from).toISOString(),
      to: new Date(from + 7 * DAY).toISOString(),
    };
  });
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
      <Readout hint="Point at a week, or tab here and use the arrow keys. Click or press Enter to see its jobs.">
        {activeRow ? (
          <>
            <span className="font-medium text-foreground">{activeRow.range}</span>: {formatMoney(activeRow.paidMinor)} paid, {formatMoney(activeRow.unpaidMinor)} unpaid. Enter to see these jobs.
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
            <linearGradient id="fill-paid" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--primary-hi)" />
              <stop offset="100%" stopColor="var(--primary)" />
            </linearGradient>
            <pattern id="hatch-unpaid" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="var(--chart-2)" />
              <rect width="1.5" height="6" fill="var(--hatch-stripe)" />
            </pattern>
          </defs>
          <CartesianGrid vertical={false} strokeDasharray="0" stroke="var(--chart-grid)" />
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
                    ...(hidden.paidMinor ? [] : [{ label: "Paid", value: r.paidMinor, swatch: "bg-(image:--primary-gradient)" }]),
                    ...(hidden.unpaidMinor ? [] : [{ label: "Billed, not paid yet", value: r.unpaidMinor, swatch: "hatch-accent" }]),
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
          <Bar dataKey="paidMinor" stackId="r" hide={hidden.paidMinor} fill="url(#fill-paid)" radius={hidden.unpaidMinor ? [4, 4, 4, 4] : [0, 0, 4, 4]} stroke="var(--row-bg)" strokeWidth={2} isAnimationActive={motionOk} animationDuration={500} animationEasing="ease-out">
            {rows.map((r, i) => (
              <Cell key={r.from} fillOpacity={fade(i)} style={{ filter: focus.active === i ? "drop-shadow(0 4px 10px var(--edge-hover))" : undefined, transition: "fill-opacity 160ms, filter 200ms" }} />
            ))}
          </Bar>
          <Bar dataKey="unpaidMinor" stackId="r" hide={hidden.unpaidMinor} fill="url(#hatch-unpaid)" radius={hidden.paidMinor ? [4, 4, 4, 4] : [4, 4, 0, 0]} stroke="var(--row-bg)" strokeWidth={2} isAnimationActive={motionOk} animationDuration={500} animationEasing="ease-out">
            {rows.map((r, i) => (
              <Cell key={r.from} fillOpacity={fade(i)} style={{ filter: focus.active === i ? "drop-shadow(0 4px 10px var(--edge-hover))" : undefined, transition: "fill-opacity 160ms, filter 200ms" }} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

function CityChart({ summary, lk }: { summary: DashboardSummary; lk: Lookups }) {
  const { persona, cityScope, setCityScope } = useSession();
  const navigate = useNavigate();
  const cities = summary.revenueByCity.map((c) => ({ ...c, name: lk.city(c.cityId) })).sort((a, b) => b.revenueMinor - a.revenueMinor);
  const top = cities[0]?.cityId;
  const canScope = persona.cityId === null;
  const open = (i: number) => {
    const c = cities[i];
    if (!c) return;
    if (!canScope || cityScope === c.cityId) {
      void navigate("/jobs?seg=done");
      return;
    }
    const before = cityScope;
    setCityScope(c.cityId);
    undoToast(`Showing ${c.name} only`, () => setCityScope(before), "Every number on the page now covers this city.");
  };
  const focus = useBarFocus(cities.length, open);
  const activeCity = focus.active === null ? undefined : cities[focus.active];
  const verb = canScope && cities.length > 1 ? "show only that city" : "see its jobs";
  return (
    <div className="flex flex-1 flex-col gap-3 rounded-xl border border-border p-4">
      <p className="flex items-center gap-1.5 text-xs">
        <span aria-hidden className="dot-accent size-2.5 rounded-[3px]" />
        <span className="font-medium">{cities[0]?.name ?? "No city"}</span> <span className="text-muted-foreground">earned the most</span>
      </p>
      <Readout hint={`Point at a city, or tab here and use the arrow keys. Click or press Enter to ${verb}.`}>
        {activeCity ? (
          <>
            <span className="font-medium text-foreground">{activeCity.name}</span>: {formatMoney(activeCity.revenueMinor)} earned. Enter to {verb}.
          </>
        ) : null}
      </Readout>
      <ChartContainer
        config={cityConfig}
        role="group"
        aria-label={`Money by city, ${cities.length} cities. Use the arrow keys to move between cities and Enter to open one.`}
        className="aspect-auto min-h-56 w-full flex-1 cursor-pointer rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        {...focus.container}
      >
        <BarChart data={cities} margin={{ top: 20, right: 0, left: 0, bottom: 0 }} barCategoryGap="28%" accessibilityLayer={false} {...focus.chart}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="name" tickLine={false} axisLine={false} tickMargin={8} fontSize={11} interval={0} />
          <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={axisMoney} fontSize={11} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", radius: 8 }}
            content={({ active, payload }) => {
              const c = payload?.[0]?.payload as (typeof cities)[number] | undefined;
              if (!active || !c) return null;
              const share = cities.reduce((s, x) => s + x.revenueMinor, 0);
              return (
                <TooltipCard
                  title={c.name}
                  rows={[{ label: share ? `Earned · ${Math.round((c.revenueMinor / share) * 100)}% of all` : "Earned", value: c.revenueMinor, swatch: c.cityId === top ? "dot-accent" : "bg-chart-muted" }]}
                  footer={canScope && cities.length > 1 ? "Click to show only this city" : "Click to see its jobs"}
                />
              );
            }}
          />
          {activeCity ? <ReferenceLine y={activeCity.revenueMinor} stroke="var(--foreground)" strokeOpacity={0.55} strokeDasharray="4 4" /> : null}
          <Bar dataKey="revenueMinor" radius={[4, 4, 4, 4]} isAnimationActive={motionOk} animationDuration={500} animationEasing="ease-out">
            {cities.map((c, i) => (
              <Cell
                key={c.cityId}
                fill={c.cityId === top ? "var(--primary)" : "var(--chart-muted)"}
                fillOpacity={focus.active === null || focus.active === i ? 1 : 0.4}
              />
            ))}
            <LabelList dataKey="revenueMinor" position="top" offset={6} formatter={(v: unknown) => axisMoney(Number(v))} className="fill-foreground text-[11px]" />
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

export function RevenueChartCard({ summary, lk }: { summary: DashboardSummary; lk: Lookups }) {
  // Tabs live in the URL so a shared link opens the same view.
  const [params, setParams] = useSearchParams();
  const view = params.get("revenue") === "city" ? "city" : "week";
  const hasMoney = summary.revenueByWeek.some((w) => w.paidMinor + w.unpaidMinor > 0) || summary.revenueByCity.some((c) => c.revenueMinor > 0);
  const setView = (v: "week" | "city") => setParams((p) => (v === "week" ? p.delete("revenue") : p.set("revenue", v), p), { replace: true });
  return (
    <Card
      labelledBy="revenue-chart"
      title="Money coming in"
      info="What finished jobs earned. Teal is money already paid; striped apricot is billed but not paid yet. Taller bars are better. Click a bar to dig in."
      description={view === "week" ? `Each week for the last ${summary.revenueByWeek.length} weeks.` : `Each city, ${summary.periodLabel}.`}
      className="h-full"
      action={
        <SegmentTabs
          label="Show money"
          value={view}
          onChange={(v) => setView(v as "week" | "city")}
          segments={[
            { value: "week", label: "By week" },
            { value: "city", label: "By city" },
          ]}
        />
      }
    >
      <SwitchPanel value={view} order={["week", "city"]} animateHeight={false} className="flex flex-1 flex-col">
        {!hasMoney ? (
          <ChartEmpty
            title="No money yet"
            description="Bars appear once your first job is finished and billed."
            action={<LinkButton to="/jobs" variant="outline" size="sm">See jobs</LinkButton>}
          />
        ) : view === "week" ? (
          <WeekChart summary={summary} />
        ) : (
          <CityChart summary={summary} lk={lk} />
        )}
      </SwitchPanel>
    </Card>
  );
}
