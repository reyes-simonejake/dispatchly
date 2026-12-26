import type { PayStatementDetail } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Info, ReceiptText, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError } from "@/api/client";
import { queries } from "@/api/queries";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { LinkButton } from "@/components/link-button";
import { AdjustmentDialog } from "@/components/pay/adjustment-dialog";
import { RecordHeader } from "@/components/pay/pay-header";
import { PrintSlip, Slip, type SlipProps } from "@/components/pay/slip";
import { errorCode, usePayMutations } from "@/components/pay/use-pay-mutations";
import { EmptyState, ErrorState } from "@/components/states/states";
import { PayStatusLabel } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime, formatMoney } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { ROLE_LABEL } from "@/lib/nav";
import { approveFrom, basisSentence, periodHasEnded, periodLabel, signed } from "@/lib/pay-words";
import { useSession } from "@/lib/session";
import { RouteGate } from "./route-gate";

function StatementScreen({ statementId }: { statementId: string }) {
  const { persona } = useSession();
  const query = useQuery(queries.payStatement(persona.id, statementId));
  // Remembered so that a statement which disappears on recalculation can still point back to its run.
  const [runId, setRunId] = useState<string | null>(null);
  if (query.data && query.data.payRunId !== runId) setRunId(query.data.payRunId);
  const gone = query.error instanceof ApiError && query.error.status === 404;

  if (gone) {
    return (
      <EmptyState
        icon={ReceiptText}
        title="This pay statement is no longer there"
        description="The pay run was recalculated and nothing is left on it for this person, or it belongs to another city."
        action={
          <LinkButton to={runId ? `/pay/runs/${runId}` : "/pay"} variant="default">
            {runId ? "Back to the pay run" : "See pay runs"}
          </LinkButton>
        }
      />
    );
  }
  if (query.isPending) {
    return (
      <div role="status" className="grid gap-6">
        <span className="sr-only">Loading the pay statement…</span>
        <Skeleton className="h-24 w-2/3 rounded-(--radius-card-size) bg-card" />
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <Skeleton className="h-96 rounded-(--radius-card-size) bg-card" />
          <Skeleton className="h-56 rounded-(--radius-card-size) bg-card" />
        </div>
      </div>
    );
  }
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} what="this pay statement" />;
  return <Statement statement={query.data} />;
}

function Statement({ statement: s }: { statement: PayStatementDetail }) {
  const { persona } = useSession();
  const lk = useLookups();
  const run = useQuery(queries.payRun(persona.id, s.payRunId));
  const { approve, markPaid, removeAdjustment } = usePayMutations();
  /** The total the approver was looking at when they pressed Approve: exactly this is sent. */
  const [approving, setApproving] = useState<number | null>(null);
  const [paying, setPaying] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; amountMinor: number } | null>(null);
  /** The total before a refused approval, to say what it changed from. */
  const [before, setBefore] = useState<number | null>(null);

  const draft = s.status === "DRAFT";
  const ended = periodHasEnded(s.periodEnd);
  const managersOwn = persona.role === "CITY_MANAGER" && s.role === "CITY_MANAGER";
  const blocked = !s.canAct;
  const busy = approve.isPending || markPaid.isPending;
  const next = run.data?.statements.find((o) => o.id !== s.id && o.status === "DRAFT" && o.canAct && o.missingAmountCount === 0);
  const problem = approve.error ?? markPaid.error;
  const changed = errorCode(approve.error) === "pay_run_changed";

  const slip: SlipProps = {
    title: s.userName,
    subtitle: `${ROLE_LABEL[s.role]}, ${lk.city(s.cityId)}, ${periodLabel(s.periodStart, s.periodEnd)}${s.number ? `, ${s.number}` : ""}`,
    stamp: <PayStatusLabel status={s.status} />,
    netMinor: s.netMinor,
    payoutMinor: s.payoutMinor,
    payLabel: s.status === "PAID" ? "Paid" : "To pay",
    footnote: s.role === "SUBCONTRACTOR" && !draft ? "This is the partner team’s self-billing invoice. It is not a tax document." : undefined,
    lines: s.lines.map((l) => ({
      key: l.id,
      kind: l.kind,
      amountMinor: l.amountMinor,
      jobReference: l.jobReference,
      serviceName: l.serviceName,
      completedAt: l.completedAt,
      note: l.kind === "ADJUSTMENT" ? [l.reason, l.createdByName ? `Added by ${l.createdByName}` : null].filter(Boolean).join(". ") : l.kind === "COMMISSION" ? basisSentence(l) : l.reason,
      jobHref: l.jobId ? `/jobs?open=${l.jobId}` : undefined,
      onRemove: l.kind === "ADJUSTMENT" && draft && s.canAct ? () => setRemoving(l) : undefined,
    })),
  };

  return (
    <>
      <RecordHeader back={`/pay/runs/${s.payRunId}`} backLabel="Pay run" title={`${s.userName}’s pay`} actions={<PrintSlip {...slip} />} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Slip {...slip} />
        <aside aria-label="What to do" className="surface-card grid gap-4 p-5 max-lg:order-first lg:sticky lg:top-6">
          {s.missingAmountCount > 0 && draft ? (
            <p className="flex items-start gap-2 rounded-xl bg-accent-soft p-3 text-sm">
              <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>
                {s.missingAmountCount === 1 ? "One job has" : `${s.missingAmountCount} jobs have`} no agreed amount.{" "}
                <Link to={`/pay/runs/${s.payRunId}`} className="font-medium underline underline-offset-4">
                  Set it on the pay run
                </Link>{" "}
                before approving.
              </span>
            </p>
          ) : null}
          <p className={blocked && draft ? "sr-only" : "text-sm text-muted-foreground"}>
            {s.status === "PAID"
              ? `Paid ${s.paidAt ? formatDateTime(s.paidAt) : ""}. Approved by ${s.approvedByName ?? "a manager"}.`
              : s.status === "APPROVED"
                ? `Approved by ${s.approvedByName ?? "a manager"}${s.approvedAt ? ` on ${formatDateTime(s.approvedAt)}` : ""}. Lines can’t change now.`
                : ended
                  ? "Check each line, then approve. Approving freezes the lines."
                  : `This period is still running. You can approve from ${approveFrom(s.periodEnd)}.`}
          </p>
          {blocked && s.status !== "PAID" ? (
            <p className="rounded-xl bg-muted p-3 text-sm font-medium">{managersOwn && s.userId !== persona.id ? "The owner approves and pays managers." : "This is your own pay. Someone else has to approve it."}</p>
          ) : null}
          {problem && !blocked ? (
            <p role="alert" className="rounded-xl bg-muted p-3 text-sm font-medium">
              {changed && before !== null && before !== s.netMinor ? `The total changed while you were looking: it was ${signed(before)} and is now ${signed(s.netMinor)}. Check the lines, then approve again.` : problem.message}
            </p>
          ) : null}
          {s.canAct && draft ? (
            <div className="grid gap-2">
              <Button
                size="lg"
                disabled={!ended || s.missingAmountCount > 0 || busy}
                onClick={() => {
                  approve.reset();
                  setApproving(s.netMinor);
                }}
              >
                {approve.isPending ? "Approving…" : `Approve ${formatMoney(s.payoutMinor)}`}
              </Button>
              <Button variant="outline" onClick={() => setAdjusting(true)}>
                <SlidersHorizontal aria-hidden />
                Add an adjustment
              </Button>
            </div>
          ) : null}
          {s.canAct && s.status === "APPROVED" ? (
            <div className="grid gap-2">
              <Button size="lg" disabled={busy} onClick={() => setPaying(true)}>
                {markPaid.isPending ? "Saving…" : "Mark as paid"}
              </Button>
              <p className="text-xs text-muted-foreground">Dispatchly sends no money. Pay them first, then record it here.</p>
            </div>
          ) : null}
          {next ? (
            <div className="border-t border-border pt-3">
            <Link to={`/pay/statements/${next.id}`} className="flex min-h-11 items-center justify-between gap-3 rounded-lg text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
              <span className="min-w-0">
                <span className="block text-xs text-muted-foreground">Next to approve</span>
                <span className="block truncate font-medium">{next.userName}</span>
              </span>
              <ArrowRight aria-hidden className="size-4 shrink-0" />
            </Link>
            </div>
          ) : null}
        </aside>
      </div>

      <AdjustmentDialog statement={s} open={adjusting} onClose={() => setAdjusting(false)} />
      <ConfirmDialog
        open={approving !== null}
        title={`Approve pay for ${s.userName}?`}
        description={approving === null ? "" : `${formatMoney(Math.max(0, approving))} for ${periodLabel(s.periodStart, s.periodEnd)}. After this the lines can’t change; anything else goes on the next pay run.`}
        confirmLabel="Approve"
        onCancel={() => setApproving(null)}
        onConfirm={() => {
          if (approving !== null) {
            setBefore(approving);
            approve.mutate({ statementId: s.id, expectedNetMinor: approving });
          }
          setApproving(null);
        }}
      />
      <ConfirmDialog
        open={paying}
        title={`Mark ${s.userName} as paid?`}
        description={`This records that you handed over ${formatMoney(s.payoutMinor)}. It does not send any money, and it can’t be undone here.`}
        confirmLabel="Yes, I paid it"
        onCancel={() => setPaying(false)}
        onConfirm={() => {
          markPaid.mutate(s.id);
          setPaying(false);
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        title="Remove this adjustment?"
        description={removing ? `${signed(removing.amountMinor)} comes off ${s.userName}’s pay slip.` : ""}
        confirmLabel="Remove it"
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) removeAdjustment.mutate({ statementId: s.id, lineId: removing.id });
          setRemoving(null);
        }}
      />
    </>
  );
}

export default function PayStatementRoute() {
  const { statementId = "" } = useParams();
  return (
    <RouteGate routeId="pay">
      <StatementScreen key={statementId} statementId={statementId} />
    </RouteGate>
  );
}
