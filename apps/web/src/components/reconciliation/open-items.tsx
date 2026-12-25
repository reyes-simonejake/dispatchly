import type { PaymentAnomaly } from "@dispatchly/shared";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Check, CircleCheck } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { queries, type QueryScope } from "@/api/queries";
import { Pager, PageRange } from "@/components/data-table/pager";
import { QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime, formatMoney } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { MISMATCH_NEXT, MISMATCH_WORDS } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { ResolveDialog } from "./resolve-dialog";

const PAGE_SIZE = 5;

/**
 * What the system noticed about money and nobody has dealt with yet. Not tied to the dates above: an old problem stays
 * here until the owner marks it handled. City managers read their cities' items.
 */
export function OpenItems({ scope }: { scope: QueryScope }) {
  const [page, setPage] = useState(1);
  const list = useQuery(queries.anomalies(scope, page, PAGE_SIZE));
  const [resolving, setResolving] = useState<{ item: PaymentAnomaly; where: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { persona } = useSession();
  const canResolve = persona.role === "ADMIN";
  const total = list.data?.total;

  // A new city, or the last item of a page just handled: step back to a page that exists.
  const pageCount = Math.max(1, Math.ceil((total ?? 0) / PAGE_SIZE));
  if (total !== undefined && !list.isPlaceholderData && page > pageCount) setPage(pageCount);

  return (
    <section aria-labelledby="open-items-title" className="surface-card grid gap-1 p-3 sm:p-5">
      <div className="grid gap-1.5 px-1.5 pt-1.5 sm:px-0 sm:pt-0">
        <h2 id="open-items-title" ref={heading} tabIndex={-1} className="flex items-center gap-2 text-base font-normal outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-lg">
          Open items to check
          {total ? <span className="rounded-full bg-primary px-2 py-0.5 text-xs leading-none font-medium text-primary-foreground nums">{total}</span> : null}
        </h2>
        <p className="max-w-[65ch] text-sm text-muted-foreground text-pretty">
          Money problems noticed on any date, not only the ones above.{canResolve ? "" : " Only the owner can mark them handled."}
        </p>
      </div>
      <QueryView
        query={list}
        what="the open items"
        empty={null}
        loading={
          <div role="status" className="grid gap-2 pt-2">
            <span className="sr-only">Loading open items…</span>
            <Skeleton className="h-20 rounded-xl" />
            <Skeleton className="h-20 rounded-xl" />
          </div>
        }
      >
        {(data) =>
          data.total === 0 ? (
            <p className="mt-2 flex items-center gap-2 rounded-xl bg-muted p-3 text-sm">
              <CircleCheck aria-hidden className="size-4 shrink-0" />
              Nothing is waiting to be checked.
            </p>
          ) : (
            <>
              <ItemList items={data.items} canResolve={canResolve} busy={list.isPlaceholderData} onResolve={(item, where) => setResolving({ item, where })} />
              {data.total > PAGE_SIZE ? (
                <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 px-2 pt-2">
                  <PageRange from={(page - 1) * PAGE_SIZE + 1} to={Math.min(data.total, page * PAGE_SIZE)} total={data.total} noun="items" />
                  <Pager label="Open item pages" pageIndex={page - 1} pageCount={pageCount} onPageChange={(i) => setPage(i + 1)} />
                </div>
              ) : null}
            </>
          )
        }
      </QueryView>
      <ResolveDialog target={resolving} onClose={() => setResolving(null)} fallbackFocus={() => heading.current?.focus()} />
    </section>
  );
}

function ItemList({ items, canResolve, busy, onResolve }: { items: PaymentAnomaly[]; canResolve: boolean; busy: boolean; onResolve: (item: PaymentAnomaly, where: string) => void }) {
  const { persona, cityScope } = useSession();
  const lk = useLookups();
  // The item carries ids only, so the invoice number and customer are read from the invoice itself.
  const invoiceIds = [...new Set(items.flatMap((i) => i.invoiceId ?? []))];
  const invoices = useQueries({ queries: invoiceIds.map((id) => queries.invoice(persona.id, id)) });
  const invoiceOf = new Map(invoiceIds.map((id, i) => [id, invoices[i]]));

  return (
    <ul aria-label="Open items" aria-busy={busy}>
      {items.map((item) => {
        const query = item.invoiceId ? invoiceOf.get(item.invoiceId) : undefined;
        const invoice = query?.data;
        const where = invoice ? `${invoice.number ?? "Invoice"} for ${invoice.customerName}` : "this payment";
        return (
          <li key={item.id} className="relative grid gap-2.5 px-1.5 py-4 after:pointer-events-none after:absolute after:inset-x-1.5 after:bottom-0 after:h-px after:bg-foreground/[0.08] last:after:hidden sm:px-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-center md:gap-6">
            <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2.5">
              <span aria-hidden className="dot-accent mt-1.5 size-2 rounded-full" />
              <div className="grid min-w-0 gap-1">
                <p className="text-sm leading-snug font-medium">
                  {MISMATCH_WORDS[item.kind]}
                  {item.amountMinor !== null ? <span className="nums">: {formatMoney(item.amountMinor)}</span> : null}
                </p>
                <p className="max-w-[65ch] text-sm text-muted-foreground text-pretty">{MISMATCH_NEXT[item.kind]}</p>
                <p className="min-w-0 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                  {item.invoiceId === null ? (
                    "Not on any invoice"
                  ) : invoice ? (
                    <>
                      <Link to={`/invoices?open=${item.invoiceId}`} className="text-foreground underline underline-offset-4 outline-none nums focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:inline-block pointer-coarse:py-1.5">
                        {invoice.number ?? "Invoice"}
                      </Link>{" "}
                      · {invoice.customerName}
                    </>
                  ) : query?.isError ? (
                    <Link to={`/invoices?open=${item.invoiceId}`} className="text-foreground underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                      Open the invoice
                    </Link>
                  ) : (
                    "Finding the invoice…"
                  )}
                  {cityScope === null ? ` · ${lk.city(item.cityId)}` : ""} · <span className="whitespace-nowrap">Noticed {formatDateTime(item.detectedAt)}</span>
                </p>
              </div>
            </div>
            {canResolve ? (
              <Button variant="outline" size="sm" className="justify-self-end pointer-coarse:h-11" onClick={() => onResolve(item, where)} aria-label={`Mark handled: ${MISMATCH_WORDS[item.kind]}, ${where}`}>
                <Check aria-hidden />
                Mark handled
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
