import type { Customer, Quote } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { FileText, Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { queries } from "@/api/queries";
import { Truncate } from "@/components/data-table/cells";
import { EmptyState, ErrorState, LoadingState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { formatDay, formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { QuoteStatusChip } from "./quote-chip";
import { QuoteSheet } from "./quote-sheet";
import { QuoteSummarySheet } from "./quote-summary";

const SHOWN = 5;

/** A customer's quotes, newest first, with the one next step: make a new one. Used in the customer record. */
export function CustomerQuotes({ customer }: { customer: Pick<Customer, "id" | "name" | "cityId"> }) {
  const { persona } = useSession();
  const query = useQuery(queries.customerQuotes(persona.id, customer.id));
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const items: Quote[] = query.data?.items ?? [];
  const opened = items.find((q) => q.id === openId);

  return (
    <div className="grid gap-3">
      {query.isPending ? (
        <LoadingState rows={2} label="Loading quotes" />
      ) : query.isError ? (
        <ErrorState error={query.error} what="their quotes" onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={FileText} size="compact" title="No quotes yet" description="Make a quote to send them a price. When they accept, you can book the job." />
      ) : (
        <ul className="grid gap-2" aria-label="Quotes for this customer">
          {items.slice(0, SHOWN).map((q) => (
            <li key={q.id}>
              <button
                type="button"
                onClick={() => setOpenId(q.id)}
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <span className="grid min-w-0 gap-0.5">
                  <Truncate className="text-sm font-medium">{q.service?.name ?? "Custom items"}</Truncate>
                  <span className="text-xs text-muted-foreground nums">
                    {formatMoney(q.totalMinor)} · {formatDay(q.createdAt)}
                  </span>
                </span>
                <QuoteStatusChip quote={q} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)}>
          <Plus aria-hidden />
          New quote
        </Button>
        {items.length > SHOWN ? (
          <Button asChild variant="ghost" size="sm">
            <Link to={`/quotes?q=${encodeURIComponent(customer.name)}`}>See all {items.length}</Link>
          </Button>
        ) : null}
      </div>
      <QuoteSheet open={creating} onOpenChange={setCreating} customer={customer} />
      {opened ? <QuoteSummarySheet key={opened.id} open onOpenChange={(o) => (o ? undefined : setOpenId(null))} quote={opened} /> : null}
    </div>
  );
}
