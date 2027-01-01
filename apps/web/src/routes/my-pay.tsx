/**
 * The signed-in person's own approved pay, from `MyPayStatement` alone: job, service, date and their amount.
 * No rate, base, crew size or price exists in that shape, so none can appear here.
 */
import type { MyPayStatement } from "@dispatchly/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Wallet } from "lucide-react";
import { useSearchParams } from "react-router";
import { queries } from "@/api/queries";
import { PayTabs } from "@/components/pay/pay-tabs";
import { PrintSlip, Slip, type SlipProps } from "@/components/pay/slip";
import { EmptyState, ErrorState } from "@/components/states/states";
import { PayStatusLabel, Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDay, formatMoney } from "@/lib/format";
import { periodLabel } from "@/lib/pay-words";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { RouteGate } from "./route-gate";

const statusWords = (s: MyPayStatement) => (s.status === "PAID" ? `Paid${s.paidAt ? ` ${formatDay(s.paidAt)}` : ""}` : "Approved, not paid yet");

function slipOf(s: MyPayStatement, name: string, partner: boolean): SlipProps {
  return {
    title: periodLabel(s.periodStart, s.periodEnd),
    subtitle: [name, s.cityName, s.number].filter(Boolean).join(", "),
    stamp: s.status === "PAID" ? <PayStatusLabel status="PAID" /> : <Status tone="normal" label="Not paid yet" />,
    netMinor: s.netMinor,
    payoutMinor: s.payoutMinor,
    payLabel: s.status === "PAID" ? "Paid to you" : "Coming to you",
    footnote: partner ? "This is your self-billing invoice for these jobs. It is not a tax document." : "A question about a line? Ask your manager.",
    lines: s.lines.map((l, i) => ({ key: `${s.id}-${i}`, kind: l.kind, amountMinor: l.amountMinor, jobReference: l.jobReference, serviceName: l.serviceName, completedAt: l.completedAt, note: l.reason })),
  };
}

function MyPayScreen() {
  const { persona } = useSession();
  const query = useInfiniteQuery(queries.myPay(persona.id));
  const [params, setParams] = useSearchParams();
  const all = query.data?.pages.flat() ?? [];
  const open = all.find((s) => s.id === params.get("open")) ?? all[0];
  const waiting = all.filter((s) => s.status === "APPROVED").reduce((sum, s) => sum + s.payoutMinor, 0);
  const select = (id: string) => setParams((p) => (p.set("open", id), p), { replace: true });

  return (
    <>
      {persona.role === "CITY_MANAGER" ? <PayTabs /> : null}
      <header className="min-w-0">
        <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] sm:text-[2rem]">My pay</h1>
        <p className="mt-1.5 max-w-[65ch] text-sm text-muted-foreground text-pretty">
          {waiting > 0 ? `${formatMoney(waiting)} is approved and on its way to you.` : "What you earned from finished jobs, and when it was paid."}
        </p>
      </header>
      {query.isPending ? (
        <div role="status" className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <span className="sr-only">Loading your pay…</span>
          <Skeleton className="h-40 rounded-(--radius-card-size) bg-card lg:h-96" />
          <Skeleton className="h-96 rounded-(--radius-card-size) bg-card" />
        </div>
      ) : !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} what="your pay" />
      ) : !open ? (
        <EmptyState icon={Wallet} title="No pay to show yet" description="Your pay appears here once a manager approves it. Pay is worked out twice a month, after the 15th and at the end of the month." />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <div className="min-w-0">
            {/* A sideways strip on a phone, so the slip itself stays near the top. */}
            <ul aria-label="Pay periods" className="flex snap-x gap-2 overflow-x-auto p-1 lg:surface-card lg:grid lg:gap-1 lg:overflow-visible lg:p-2">
              {all.map((s) => {
                const on = s.id === open.id;
                return (
                  <li key={s.id} className="shrink-0 snap-start max-lg:w-56">
                    <button
                      type="button"
                      aria-current={on ? "true" : undefined}
                      onClick={() => select(s.id)}
                      className={cn(
                        "grid w-full gap-0.5 rounded-2xl px-4 py-3 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
                        on ? "bg-ink text-ink-foreground" : "bg-card hover:bg-muted",
                      )}
                    >
                      <span className="text-xs">{periodLabel(s.periodStart, s.periodEnd)}</span>
                      {s.cityName ? <span className="text-xs font-medium break-words">{s.cityName}</span> : null}
                      <span className="text-xl font-light nums">{formatMoney(s.payoutMinor)}</span>
                      <span className={cn("text-xs", on ? "opacity-80" : "text-muted-foreground")}>{statusWords(s)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {query.hasNextPage ? (
              <Button variant="outline" size="sm" className="mt-2" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                {query.isFetchingNextPage ? "Loading…" : "Show older pay"}
              </Button>
            ) : null}
          </div>
          <div className="grid gap-3">
            <Slip {...slipOf(open, persona.name, persona.role === "SUBCONTRACTOR")} />
            <div className="justify-self-end">
              <PrintSlip {...slipOf(open, persona.name, persona.role === "SUBCONTRACTOR")} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function MyPayRoute() {
  return (
    <RouteGate routeId="mypay">
      <MyPayScreen />
    </RouteGate>
  );
}
