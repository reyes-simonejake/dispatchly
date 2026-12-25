import { type PaymentListItem, PaymentMethod, type PaymentStatus } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Banknote } from "lucide-react";
import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import { queries } from "@/api/queries";
import { BillingHeader, RowsSkeleton } from "@/components/billing/billing-screen";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { PageRange, Pager } from "@/components/data-table/pager";
import { FilterSelect, SegmentTabs } from "@/components/data-table/toolbar";
import { useTableUrlState } from "@/components/data-table/url-state";
import { PaymentRow } from "@/components/payments/payment-row";
import { RefundDialog } from "@/components/payments/refund-dialog";
import { usePaymentMutations } from "@/components/payments/use-payment-mutations";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { METHOD_LABEL } from "@/lib/payment-words";
import { useScope, useSession } from "@/lib/session";
import { useClampPage } from "@/lib/use-clamp-page";
import { RouteGate } from "./route-gate";

const PAGE_SIZE = 10;
const TABS = [
  { value: "all", label: "All" },
  { value: "SUCCEEDED", label: "Received" },
  { value: "PENDING", label: "Waiting" },
  { value: "FAILED", label: "Failed" },
  { value: "REFUNDED", label: "Refunded" },
];

function PaymentsScreen() {
  const scope = useScope();
  const { cityScope } = useSession();
  const lk = useLookups();
  const url = useTableUrlState({ defaultSort: { id: "newest", desc: true } });
  const [params, setParams] = useSearchParams();
  const invoiceId = params.get("invoice") ?? undefined;
  const status = TABS.some((t) => t.value === url.segment && t.value !== "all") ? (url.segment as PaymentStatus) : undefined;
  const method = PaymentMethod.safeParse(url.filter("method")).data;
  const city = cityScope === null ? (url.filter("city") ?? undefined) : undefined;
  const page = url.pagination.pageIndex + 1;
  const query = useQuery(queries.payments({ ...scope, cityId: scope.cityId ?? city ?? null }, { status, method, invoiceId, page, pageSize: PAGE_SIZE }));
  const { cancelLink } = usePaymentMutations();
  const [refunding, setRefunding] = useState<PaymentListItem | null>(null);
  const [cancelling, setCancelling] = useState<PaymentListItem | null>(null);
  const filtered = Boolean(status || method || city || invoiceId);
  const pastEnd = useClampPage(
    page,
    query.isPlaceholderData ? undefined : query.data?.total,
    PAGE_SIZE,
    useCallback((p: number) => setParams((next) => (p > 1 ? next.set("page", String(p)) : next.delete("page"), next), { replace: true }), [setParams]),
  );

  const clear = () =>
    setParams((p) => {
      for (const k of ["seg", "method", "city", "invoice", "page"]) p.delete(k);
      return p;
    }, { replace: true });

  return (
    <>
      <BillingHeader title="Payments" description="Money that came in, what is still waiting, and what went back." />
      <div className="flex flex-wrap items-center gap-2">
        <FilterSelect label="How it was paid" value={method ?? null} onChange={(v) => url.setFilter("method", v)} anyLabel="Any way of paying" options={PaymentMethod.options.map((m) => ({ value: m, label: METHOD_LABEL[m] }))} className="min-w-46 flex-1 sm:w-48 sm:flex-none" />
        {cityScope === null ? <FilterSelect label="City" value={city ?? null} onChange={(v) => url.setFilter("city", v)} anyLabel="All cities" options={lk.cities.map((c) => ({ value: c.id, label: c.name }))} className="min-w-36 flex-1 sm:w-44 sm:flex-none" /> : null}
        {filtered ? (
          <Button variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={clear}>
            {invoiceId ? "Show all payments" : "Clear filters"}
          </Button>
        ) : null}
      </div>

      <section aria-label="Payments" tabIndex={-1} data-focus-home className="theme-dark glass-smoke outline-none focus-visible:ring-3 focus-visible:ring-ring/50 rounded-(--radius-card-size) p-3 text-foreground sm:p-6">
        <div className="flex flex-col gap-3 px-1.5 pb-2 pt-1 sm:px-0 sm:pt-0 md:flex-row md:items-center md:justify-between">
          <h2 className="text-base font-normal sm:text-lg">{invoiceId ? "Payments on one invoice" : "Newest first"}</h2>
          <SegmentTabs label="Show payments" value={status ?? "all"} onChange={url.setSegment} segments={TABS} />
        </div>
        <QueryView
          query={query}
          what="your payments"
          loading={<RowsSkeleton label="Loading payments…" />}
          isEmpty={(d) => d.total === 0}
          empty={
            filtered ? (
              <EmptyState size="panel" icon={Banknote} title="No payments match" description="Try another tab or clear the filters." action={<Button variant="outline" onClick={clear}>Clear filters</Button>} />
            ) : (
              <EmptyState size="panel" icon={Banknote} title="No payments yet" description="A payment shows up here when a customer pays by card, or when one is recorded on an invoice." action={<LinkButton to="/invoices">Go to invoices</LinkButton>} />
            )
          }
        >
          {(data) => {
            if (pastEnd) return <RowsSkeleton label="Loading payments…" />;
            const pageCount = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
            return (
              <>
                <ul aria-label="Payment list" aria-busy={query.isPlaceholderData}>
                  {data.items.map((p) => (
                    <PaymentRow key={p.id} payment={p} onRefund={() => setRefunding(p)} onCancelLink={() => setCancelling(p)} cancelling={cancelLink.isPending && cancelLink.variables?.paymentId === p.id} />
                  ))}
                </ul>
                <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 px-2 pt-3">
                  <PageRange from={(page - 1) * PAGE_SIZE + 1} to={Math.min(data.total, page * PAGE_SIZE)} total={data.total} noun={data.total === 1 ? "payment" : "payments"} />
                  <Pager label="Payment pages" pageIndex={page - 1} pageCount={pageCount} onPageChange={(i) => url.onPaginationChange({ pageIndex: i, pageSize: url.pagination.pageSize })} />
                </div>
              </>
            );
          }}
        </QueryView>
      </section>

      {/* The row as last read, so the most that can be refunded is never an old figure. */}
      <RefundDialog payment={query.data?.items.find((p) => p.id === refunding?.id) ?? refunding} onClose={() => setRefunding(null)} />
      <ConfirmDialog
        open={cancelling !== null}
        title="Cancel this pay link?"
        description={cancelling ? `The ${formatMoney(cancelling.amountMinor)} link for ${cancelling.invoiceNumber ?? cancelling.customerName} will stop working. You can make a new one.` : ""}
        confirmLabel="Cancel the link"
        onCancel={() => setCancelling(null)}
        onConfirm={() => {
          if (cancelling) cancelLink.mutate({ paymentId: cancelling.id });
          setCancelling(null);
        }}
      />
    </>
  );
}

export default function PaymentsRoute() {
  return (
    <RouteGate routeId="invoices">
      <PaymentsScreen />
    </RouteGate>
  );
}
