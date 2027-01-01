import type { PayRunDetail, PayRunWarning, PayStatementSummary } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, RefreshCw, TriangleAlert, Users } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { queries } from "@/api/queries";
import { PersonAvatar } from "@/components/common/person-avatar";
import { LinkButton } from "@/components/link-button";
import { RecordHeader } from "@/components/pay/pay-header";
import { PayoutDialog, type PayoutTarget } from "@/components/pay/payout-dialog";
import { usePayMutations } from "@/components/pay/use-pay-mutations";
import { RelativeTime } from "@/components/relative-time";
import { EmptyState, ErrorState } from "@/components/states/states";
import { PayStatusLabel, Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { ROLE_LABEL } from "@/lib/nav";
import { approveFrom, periodHasEnded, periodLabel, warningSentence, signed } from "@/lib/pay-words";
import { useSession } from "@/lib/session";
import { RouteGate } from "./route-gate";

/** Where the money in this run stands: paid, promised, and still to be checked. One bar, each part named beside it. */
function Progress({ run }: { run: PayRunDetail }) {
  const sum = (status: PayStatementSummary["status"]) => run.statements.filter((s) => s.status === status).reduce((t, s) => t + s.payoutMinor, 0);
  const parts = [
    { key: "PAID", label: "Paid", amount: sum("PAID"), fill: "bg-foreground/25" },
    { key: "APPROVED", label: "To be paid", amount: sum("APPROVED"), fill: "bg-ink" },
    { key: "DRAFT", label: "Needs approval", amount: sum("DRAFT"), fill: "bg-primary" },
  ];
  return (
    <div className="grid gap-3">
      <div aria-hidden className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-muted">
        {parts.filter((p) => p.amount > 0).map((p) => (
          <span key={p.key} className={p.fill} style={{ flexGrow: p.amount, flexBasis: 0, minWidth: "0.5rem" }} />
        ))}
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        {parts.map((p) => (
          <div key={p.key} className="flex items-center gap-2 text-sm">
            <span aria-hidden className={`size-2.5 rounded-full ${p.fill}`} />
            <dt className="text-muted-foreground">{p.label}</dt>
            <dd className="font-medium nums">{formatMoney(p.amount)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Warnings({ run }: { run: PayRunDetail }) {
  const lk = useLookups();
  const { persona } = useSession();
  const [target, setTarget] = useState<PayoutTarget | null>(null);
  if (run.warnings.length === 0) return null;
  const statementOf = (userId: string | null) => run.statements.find((s) => s.userId === userId);
  const nameOf = (userId: string | null) => statementOf(userId)?.userName ?? (userId ? lk.person(userId) : null) ?? "A team member";
  // What blocks approval comes first.
  const sorted = [...run.warnings].sort((a, b) => Number(b.kind === "PAYOUT_AMOUNT_MISSING") - Number(a.kind === "PAYOUT_AMOUNT_MISSING") || a.jobReference.localeCompare(b.jobReference));
  const fix = (w: PayRunWarning) => {
    const statement = statementOf(w.userId);
    if (w.kind === "PAYOUT_AMOUNT_MISSING" && w.userId && w.userId !== persona.id) {
      return (
        <Button size="sm" variant="ink" aria-label={`Set the amount for ${nameOf(w.userId)} on ${w.jobReference}`} onClick={() => setTarget({ jobId: w.jobId, jobReference: w.jobReference, userId: w.userId as string, userName: nameOf(w.userId), payoutMinor: null })}>
          Set amount
        </Button>
      );
    }
    if (w.kind === "CREW_CHANGED" && statement?.status === "DRAFT" && statement.canAct) {
      return (
        <LinkButton size="sm" to={`/pay/statements/${statement.id}`}>
          Open their pay
        </LinkButton>
      );
    }
    if (w.kind === "NO_RULE") {
      return (
        <LinkButton size="sm" to="/pay/rules">
          See rules
        </LinkButton>
      );
    }
    return null;
  };
  return (
    <section aria-labelledby="warnings-title" className="surface-card p-5 sm:p-6">
      <h2 id="warnings-title" className="flex items-center gap-2 text-base font-medium">
        <span className="grid size-7 place-items-center rounded-full bg-primary text-primary-foreground">
          <TriangleAlert aria-hidden className="size-4" />
        </span>
        Check before you approve
        <span className="text-sm font-normal text-muted-foreground nums">{run.warnings.length}</span>
      </h2>
      <ul className="mt-3 divide-y divide-border">
        {sorted.map((w) => (
          <li key={`${w.kind}|${w.jobId}|${w.userId}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
            <p className="min-w-0 flex-1 basis-64 text-sm text-pretty">{warningSentence(w, nameOf(w.userId))}</p>
            <div className="flex flex-wrap items-center gap-2">
              {w.kind === "PAYOUT_AMOUNT_MISSING" ? <Status tone="atRisk" label="Blocks approval" /> : null}
              <LinkButton size="sm" variant="ghost" to={`/jobs?open=${w.jobId}`} aria-label={`Open job ${w.jobReference}`}>
                Open job
              </LinkButton>
              {fix(w)}
            </div>
          </li>
        ))}
      </ul>
      <PayoutDialog target={target} onClose={() => setTarget(null)} />
    </section>
  );
}

function StatementRow({ s }: { s: PayStatementSummary }) {
  const { persona } = useSession();
  const status = s.missingAmountCount > 0 ? <Status tone="actNow" label="Amount missing" /> : <PayStatusLabel status={s.status} />;
  return (
    <li className="border-b border-foreground/[0.08] last:border-0">
      <Link to={`/pay/statements/${s.id}`} className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 rounded-2xl px-2 py-3 outline-none transition-colors hover:bg-white/[0.06] focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none sm:px-3">
        <PersonAvatar name={s.userName} size="md" />
        <span className="grid min-w-0 gap-0.5">
          <span className="text-sm font-medium break-words sm:truncate" title={s.userName}>
            {s.userName}
            {s.userId === persona.id ? " (you)" : ""}
          </span>
          <span className="text-xs text-muted-foreground">
            {ROLE_LABEL[s.role]}, {s.jobCount} {s.jobCount === 1 ? "job" : "jobs"}
          </span>
          {/* On a phone the status sits under the name, so the name is not cut off. */}
          <span className="mt-1 sm:hidden">{status}</span>
        </span>
        <span className="grid justify-items-end gap-1">
          <span className="text-base font-medium nums">{formatMoney(s.payoutMinor)}</span>
          {s.netMinor < 0 ? <span className="text-xs text-muted-foreground nums">{signed(s.netMinor)} carried over</span> : null}
          <span className="max-sm:hidden">{status}</span>
        </span>
        <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
      </Link>
    </li>
  );
}

function Run({ run }: { run: PayRunDetail }) {
  const lk = useLookups();
  const { build } = usePayMutations();
  const ended = periodHasEnded(run.periodEnd);
  return (
    <>
      <RecordHeader
        back="/pay"
        backLabel="All pay runs"
        title={`${lk.city(run.cityId)}, ${periodLabel(run.periodStart, run.periodEnd)}`}
        description={run.status !== "DRAFT" ? "Every statement in this run is approved." : ended ? "Check the warnings, then open each person’s pay and approve it." : `Still running: it can be approved from ${approveFrom(run.periodEnd)}.`}
        actions={
          run.status === "DRAFT" ? (
            <Button variant="outline" disabled={build.isPending} onClick={() => build.mutate({ cityId: run.cityId, periodStart: run.periodStart })}>
              <RefreshCw aria-hidden />
              {build.isPending ? "Recalculating…" : "Recalculate"}
            </Button>
          ) : null
        }
      />
      {build.isError ? (
        <p role="alert" className="surface-card p-4 text-sm font-medium">
          {build.error.message}
        </p>
      ) : null}
      <section aria-label="Totals" className="surface-card grid gap-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <p className="grid gap-1">
            <span className="text-sm text-muted-foreground">This run pays</span>
            <span className="text-4xl leading-none font-light tracking-[-0.03em] break-all nums sm:text-5xl">{formatMoney(run.payoutMinor)}</span>
          </p>
          <p className="text-sm text-muted-foreground">
            {run.statementCount} {run.statementCount === 1 ? "person" : "people"}. Worked out <RelativeTime iso={run.calculatedAt} />.
          </p>
        </div>
        <Progress run={run} />
      </section>
      <Warnings run={run} />
      <section aria-labelledby="people-title" className="theme-dark glass-smoke rounded-(--radius-card-size) p-3 text-foreground sm:p-6">
        <h2 id="people-title" className="px-2 pt-1 pb-2 text-base font-normal sm:px-3 sm:text-lg">
          Pay statements
        </h2>
        {run.statements.length === 0 ? (
          <EmptyState size="panel" icon={Users} title="Nobody earned anything in this period" description="Commission appears once a finished job’s invoice is paid. Recalculate after that." />
        ) : (
          <ul aria-label="Pay statements">
            {run.statements.map((s) => (
              <StatementRow key={s.id} s={s} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function RunScreen({ runId }: { runId: string }) {
  const { persona } = useSession();
  const query = useQuery(queries.payRun(persona.id, runId));
  if (query.isPending) {
    return (
      <div role="status" className="grid gap-4">
        <span className="sr-only">Loading the pay run…</span>
        <Skeleton className="h-24 w-2/3 rounded-(--radius-card-size) bg-card" />
        <Skeleton className="h-44 rounded-(--radius-card-size) bg-card" />
        <Skeleton className="h-72 rounded-(--radius-card-size) bg-card" />
      </div>
    );
  }
  if (!query.data) {
    return (
      <>
        <RecordHeader back="/pay" backLabel="All pay runs" title="Pay run" />
        <ErrorState error={query.error} onRetry={() => void query.refetch()} what="this pay run" />
      </>
    );
  }
  return <Run run={query.data} />;
}

export default function PayRunRoute() {
  const { runId = "" } = useParams();
  return (
    <RouteGate routeId="pay">
      <RunScreen key={runId} runId={runId} />
    </RouteGate>
  );
}
