import { useCallback, useState } from "react";
import { MAX_PAGE, ReconciliationMismatchKind, ReconciliationQuery, ReconciliationState } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { BookCheck } from "lucide-react";
import { useSearchParams } from "react-router";
import { ApiError } from "@/api/client";
import { queries } from "@/api/queries";
import { BillingHeader, BooksSkeleton, RowsSkeleton } from "@/components/billing/billing-screen";
import { PageRange, Pager } from "@/components/data-table/pager";
import { FilterSelect } from "@/components/data-table/toolbar";
import { BooksRow } from "@/components/reconciliation/books-row";
import { BooksSummary } from "@/components/reconciliation/books-summary";
import { OpenItems } from "@/components/reconciliation/open-items";
import { EmptyState, QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { lastDays } from "@/lib/date-range";
import { patchFilters } from "@/lib/filter-params";
import { useLookups } from "@/lib/lookups";
import { MISMATCH_WORDS, STATE_LABEL } from "@/lib/payment-words";
import { useScope, useSession } from "@/lib/session";
import { useClampPage } from "@/lib/use-clamp-page";
import { cn } from "@/lib/utils";
import { useNow } from "@/lib/use-now";
import { RouteGate } from "./route-gate";

const PAGE_SIZE = 10;
const QUICK = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

/**
 * The box keeps its own text while it is being typed. The URL updates a moment later, and a date input whose value is
 * reset in between drops the keystrokes.
 */
function DateField({ id, label, value, invalid, onChange }: { id: string; label: string; value: string; invalid: boolean; onChange: (next: string) => void }) {
  const [draft, setDraft] = useState({ from: value, text: value });
  if (draft.from !== value) setDraft({ from: value, text: value });
  return (
    <label className="grid min-w-0 gap-1 text-xs text-muted-foreground" htmlFor={id}>
      {label}
      <Input
        id={id}
        type="date"
        value={draft.text}
        aria-invalid={invalid}
        aria-describedby={invalid ? "books-range-problem" : undefined}
        onChange={(e) => {
          setDraft({ from: value, text: e.target.value });
          onChange(e.target.value);
        }}
        className="bg-card text-foreground nums sm:w-40"
      />
    </label>
  );
}

function BooksScreen() {
  const scope = useScope();
  const { cityScope } = useSession();
  const lk = useLookups();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const fallback = lastDays(90, now);
  const from = params.get("from") ?? fallback.from;
  const to = params.get("to") ?? fallback.to;
  const state = ReconciliationState.safeParse(params.get("state")).data ?? null;
  const kind = ReconciliationMismatchKind.safeParse(params.get("kind")).data ?? null;
  const city = cityScope === null ? params.get("city") : null;
  const page = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1));

  /**
   * Builds on the address bar, not on what this render drew: react-router hands its updater the params of the last render,
   * so a second change made before the next one would undo the first.
   */
  const set = (patch: Record<string, string | null>, unlessSet?: Record<string, string>) =>
    setParams(() => patchFilters(window.location.search, patch, unlessSet), { replace: true, preventScrollReset: true });

  const range = ReconciliationQuery.safeParse({ from, to });
  const rangeProblem = range.success ? null : from && to ? (range.error.issues[0]?.message ?? "Check the dates.") : "Choose both dates.";
  const who = { ...scope, cityId: scope.cityId ?? city };
  // The totals are for the whole range, so picking a pile below does not move them.
  const whole = useQuery({ ...queries.reconciliation(who, { from, to, page: 1, pageSize: 1 }), enabled: range.success });
  const list = useQuery({ ...queries.reconciliation(who, { from, to, state: state ?? undefined, kind: kind ?? undefined, page, pageSize: PAGE_SIZE }), enabled: range.success });
  const totals = whole.data;
  const toPage = useCallback((p: number) => setParams((next) => (p > 1 ? next.set("page", String(p)) : next.delete("page"), next), { replace: true, preventScrollReset: true }), [setParams]);
  const pastEnd = useClampPage(page, list.isPlaceholderData ? undefined : list.data?.total, PAGE_SIZE, toPage);
  const narrowed = Boolean(state || kind);
  const tooLarge = whole.error instanceof ApiError && whole.error.code === "reconciliation_too_large";

  return (
    <>
      <BillingHeader title="Check the books" description="Every invoice sent in these dates, next to the money that actually arrived." />

      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="grid w-full grid-cols-2 gap-2 sm:w-auto">
          {[
            { id: "from", label: "Sent from", value: from },
            { id: "to", label: "To", value: to },
          ].map((d) => (
            <DateField
              key={d.id}
              id={`books-${d.id}`}
              label={d.label}
              value={d.value}
              invalid={rangeProblem !== null}
              // The other date is written down too, if the address has none yet, so a shared link keeps the same range.
              onChange={(next) => set({ [d.id]: next }, fallback)}
            />
          ))}
        </div>
        <div role="group" aria-label="Quick dates" className="flex gap-1">
          {QUICK.map((q) => {
            const r = lastDays(q.days, now);
            const on = r.from === from && r.to === to;
            return (
              <Button key={q.days} variant="outline" size="sm" aria-pressed={on} className={cn("h-10 pointer-coarse:h-11", on && "border-ink bg-ink text-ink-foreground hover:bg-ink hover:text-ink-foreground")} onClick={() => set(r)}>
                {q.label}
              </Button>
            );
          })}
        </div>
        {cityScope === null ? <FilterSelect label="City" value={city} onChange={(v) => set({ city: v })} anyLabel="All cities" options={lk.cities.map((c) => ({ value: c.id, label: c.name }))} className="h-10! w-full sm:w-44" /> : null}
      </div>

      {rangeProblem || tooLarge ? (
        <p id="books-range-problem" role="alert" className="surface-card p-4 text-sm font-medium">
          {rangeProblem ?? "There are too many invoices in these dates to check at once. Choose fewer days or one city."}
        </p>
      ) : (
        <QueryView query={whole} what="the books" empty={null} loading={<BooksSkeleton />}>
          {(totals) => <BooksSummary summary={totals.summary} state={state} onState={(s) => set({ state: s })} />}
        </QueryView>
      )}

      {/* Outside the block above: open items do not depend on the dates, so a bad date or a slow total never hides them. */}
      <OpenItems scope={who} />

      {totals && !rangeProblem && !tooLarge ? (
        <section aria-label="Invoices checked" className="theme-dark glass-smoke rounded-(--radius-card-size) p-3 text-foreground sm:p-6">
          <div className="flex flex-col gap-3 px-1.5 pb-2 pt-1 sm:px-0 sm:pt-0 md:flex-row md:items-center md:justify-between">
            <h2 className="text-base font-normal sm:text-lg">{state ? STATE_LABEL[state] : "All invoices"}</h2>
            <FilterSelect
              label="Problem found"
              value={kind}
              onChange={(v) => set({ kind: v })}
              anyLabel="Any result"
              options={ReconciliationMismatchKind.options.filter((k) => totals.summary.byKind[k] > 0 || k === kind).map((k) => ({ value: k, label: `${MISMATCH_WORDS[k]} (${totals.summary.byKind[k]})` }))}
              className="w-full md:w-96"
            />
          </div>
          <QueryView
            query={list}
            what="these invoices"
            loading={<RowsSkeleton label="Loading invoices…" />}
            isEmpty={(d) => d.total === 0}
            empty={
              <EmptyState
                size="panel"
                icon={BookCheck}
                title={narrowed ? "No invoices match" : "No invoices in these dates"}
                description={narrowed ? "Pick another result, or show them all." : "Only sent invoices are checked. Try a wider range."}
                action={narrowed ? <Button variant="outline" onClick={() => set({ state: null, kind: null })}>Show all</Button> : <Button variant="outline" onClick={() => set(lastDays(365, now))}>Look back 1 year</Button>}
              />
            }
          >
            {(data) =>
              pastEnd ? (
                <RowsSkeleton label="Loading invoices…" />
              ) : (
              <>
                <ul aria-label="Checked invoices" aria-busy={list.isPlaceholderData}>
                  {data.items.map((row) => (
                    <BooksRow key={row.invoiceId} row={row} />
                  ))}
                </ul>
                <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 px-2 pt-3">
                  <PageRange from={(page - 1) * PAGE_SIZE + 1} to={Math.min(data.total, page * PAGE_SIZE)} total={data.total} noun={data.total === 1 ? "invoice" : "invoices"} />
                  <Pager label="Invoice pages" pageIndex={page - 1} pageCount={Math.max(1, Math.ceil(data.total / PAGE_SIZE))} onPageChange={(i) => toPage(i + 1)} />
                </div>
              </>
              )
            }
          </QueryView>
        </section>
      ) : whole.isPending && range.success ? (
        <div className="theme-dark glass-smoke rounded-(--radius-card-size) p-3 sm:p-6">
          <RowsSkeleton label="Loading invoices…" />
        </div>
      ) : null}
    </>
  );
}

export default function BooksRoute() {
  return (
    <RouteGate routeId="invoices">
      <BooksScreen />
    </RouteGate>
  );
}
