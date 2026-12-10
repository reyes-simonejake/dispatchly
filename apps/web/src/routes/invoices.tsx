import { useQuery } from "@tanstack/react-query";
import { BellRing, ChevronLeft, ChevronRight, Download, Plus, ReceiptText } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { queries } from "@/api/queries";
import type { Invoice } from "@/api/types";
import { SecondaryActions } from "@/components/header-actions";
import { iconButtonClass } from "@/components/common/icon-button";
import { SwitchPanel } from "@/components/common/switch-panel";
import { bulkButtonClass } from "@/components/data-table/cells";
import { FilterSelect, SearchInput, SegmentTabs } from "@/components/data-table/toolbar";
import { matches, useTableUrlState } from "@/components/data-table/url-state";
import { DetailSheet } from "@/components/detail-sheet";
import { CreateInvoiceSheet } from "@/components/invoices/create-invoice-sheet";
import { type DetailActions, InvoiceDetailBody, useCopy } from "@/components/invoices/invoice-detail";
import { InvoiceRow, type RowMenuActions } from "@/components/invoices/invoice-row";
import { PrintPreview } from "@/components/invoices/print-preview";
import { balanceOf, paymentLink, type Seg, SEG_STATUS, SEGS } from "@/components/invoices/shared";
import { Summary } from "@/components/invoices/summary";
import { useInvoiceMutations } from "@/components/invoices/use-invoice-mutations";
import { LinkButton } from "@/components/link-button";
import { PageHeader } from "@/components/page-header";
import { EmptyState, QueryView } from "@/components/states/states";
import { INVOICE_STATUS, InvoiceStatusLabel } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadCsv } from "@/lib/csv";
import { CSV_CURRENCY, formatDay, moneyForCsv } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { useNewParam } from "@/lib/use-new-param";
import { useScope, useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { RouteGate } from "./route-gate";

/*
 * Invoices: summary strip, then the dark list → detail workspace. The pieces live in
 * components/invoices; this file wires the list state (URL) and the mutations.
 */
const PAGE = 8;

function InvoicesWorkspace({ invoices }: { invoices: Invoice[] }) {
  const { persona, cityScope } = useSession();
  const lk = useLookups();
  const now = useNow();
  const url = useTableUrlState({ defaultSort: { id: "due", desc: false } });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const city = url.filter("city");
  const sort = url.filter("order") ?? "due";

  const { remind, send, pay } = useInvoiceMutations();
  const [previewing, setPreviewing] = useState<Invoice | null>(null);
  const settings = useQuery({ ...queries.settings(persona.id), enabled: persona.role === "ADMIN" });
  const linkCopy = useCopy();
  const actions: DetailActions = {
    remind: (ids, onDone) => remind.mutate(ids, { onSuccess: () => (setSelected(new Set()), onDone?.()) }),
    pay: (invoice, amountMinor, onDone) => pay.mutate({ invoice, amountMinor }, { onSuccess: onDone }),
    send: (id) => send.mutate(id),
    preview: setPreviewing,
    pending: remind.isPending || pay.isPending || send.isPending,
  };
  const rowMenu: RowMenuActions = {
    payInFull: (i) => pay.mutate({ invoice: i, amountMinor: balanceOf(i) }),
    remind: (i) => remind.mutate([i.id]),
    copyLink: (i) => void linkCopy.copy(paymentLink(i), "payment link"),
    preview: setPreviewing,
  };

  const searched = useMemo(
    () => invoices.filter((i) => matches(url.q, i.number, i.customerName, i.jobReference) && (city === null || i.cityId === city)),
    [invoices, url.q, city],
  );
  const counts = (s: Seg) => (s === "all" ? searched.length : searched.filter((i) => i.status === SEG_STATUS[s]).length);
  const filtered = useMemo(() => {
    const list = url.segment === "all" ? searched : searched.filter((i) => i.status === SEG_STATUS[url.segment as Exclude<Seg, "all">]);
    // Default: what needs chasing first (overdue, then unpaid by due date, drafts), paid last.
    const rank: Record<Invoice["status"], number> = { OVERDUE: 0, SENT: 1, DRAFT: 2, PAID: 3 };
    const by: Record<string, (a: Invoice, b: Invoice) => number> = {
      due: (a, b) => rank[a.status] - rank[b.status] || (a.status === "PAID" ? b.dueAt.localeCompare(a.dueAt) : a.dueAt.localeCompare(b.dueAt)),
      amount: (a, b) => b.totalMinor - a.totalMinor,
      newest: (a, b) => b.issuedAt.localeCompare(a.issuedAt),
    };
    return [...list].sort(by[sort] ?? by.due);
  }, [searched, url.segment, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE));
  const page = Math.min(url.pagination.pageIndex, pageCount - 1);
  const rows = filtered.slice(page * PAGE, page * PAGE + PAGE);
  const openId = url.open ?? rows[0]?.id ?? null;
  const openInvoice = invoices.find((i) => i.id === openId);
  const [sheetOpen, setSheetOpen] = useState(false);
  const activeFilters = [url.q, city, url.segment !== "all" ? url.segment : null, sort !== "due" ? sort : null].filter(Boolean).length;
  const overdueIds = invoices.filter((i) => i.status === "OVERDUE").map((i) => i.id);
  const setPage = (p: number) => url.onPaginationChange({ pageIndex: p, pageSize: url.pagination.pageSize });
  const showSegment = (seg: Seg) => {
    url.setSegment(seg);
    document.getElementById("invoice-list")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  };

  function exportCsv() {
    downloadCsv(
      `invoices-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Invoice", "Customer", "City", "Status", "Sent", "Due", "Paid", `Total (${CSV_CURRENCY})`],
      filtered.map((i) => [i.number, i.customerName, lk.city(i.cityId), INVOICE_STATUS[i.status].label, formatDay(i.issuedAt), formatDay(i.dueAt), i.paidAt ? formatDay(i.paidAt) : "", moneyForCsv(i.totalMinor)]),
    );
    toast.success(`Downloaded ${filtered.length} invoices`);
  }

  const segTitle = { all: "All invoices", draft: "Not sent yet", sent: "Waiting for payment", overdue: "Late payments", paid: "Paid" }[url.segment as Seg] ?? "All invoices";

  return (
    <>
      <InvoicesHeader onExport={exportCsv} />
      <Summary invoices={invoices} now={now} lk={lk} reminding={remind.isPending} onRemindOverdue={() => remind.mutate(overdueIds)} onShow={showSegment} />

      {/* Active filters row (reference: "Active filters 2" + pill selects). */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <SearchInput value={url.q} onChange={url.setQ} placeholder="Search by invoice number or name…" />
          {cityScope === null ? (
            <FilterSelect label="City" value={city} onChange={(v) => url.setFilter("city", v)} anyLabel="All cities" options={lk.cities.map((c) => ({ value: c.id, label: c.name }))} />
          ) : null}
          <FilterSelect
            label="Sort invoices"
            value={sort === "due" ? null : sort}
            onChange={(v) => url.setFilter("order", v)}
            anyLabel="Sort: needs you first"
            options={[
              { value: "amount", label: "Sort: largest first" },
              { value: "newest", label: "Sort: newest first" },
            ]}
          />
          {activeFilters > 0 ? (
            <Button variant="outline" size="sm" onClick={url.clearFilters}>
              Clear filters ({activeFilters})
            </Button>
          ) : null}
        </div>
      </div>

      {/* Ink list → detail panel. */}
      <section id="invoice-list" aria-label={segTitle} className="theme-dark glass-smoke scroll-mt-24 rounded-(--radius-card-size) p-4 text-foreground sm:p-6">
        <div className="flex flex-col gap-3 pb-4 md:flex-row md:items-center md:justify-between">
          <h2 className="text-lg font-normal">{segTitle}</h2>
          <SegmentTabs
            label="Show invoices"
            noun={["invoice", "invoices"]}
            value={url.segment}
            onChange={url.setSegment}
            segments={SEGS.map((s) => ({
              value: s,
              label: { all: "All", draft: "Not sent", sent: "Unpaid", overdue: "Late", paid: "Paid" }[s],
              count: counts(s),
            }))}
          />
        </div>
        <div className="grid gap-3 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.25fr)]">
          <div className="flex flex-col xl:min-h-[34rem]">
            <SwitchPanel value={url.segment} order={SEGS}>
            {rows.length === 0 ? (
              <div className="grid min-h-64 flex-1 place-items-center rounded-xl bg-muted p-8 text-center">
                <div className="grid max-w-xs gap-2">
                  <p className="font-medium">No invoices match</p>
                  <p className="text-sm text-muted-foreground">Try another search, or pick a different tab above.</p>
                </div>
              </div>
            ) : (
              <ul
                className="flex flex-col gap-1"
                onKeyDown={(e) => {
                  // j/k or up/down move between invoices; Enter (the row is a button) opens.
                  const keys: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };
                  const d = keys[e.key];
                  if (!d || !(e.target instanceof HTMLElement) || !e.target.matches("[data-invoice-row]")) return;
                  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-invoice-row]")];
                  const next = all[all.indexOf(e.target) + d];
                  if (next) {
                    e.preventDefault();
                    next.focus();
                  }
                }}
              >
                {rows.map((i) => (
                  <InvoiceRow
                    key={i.id}
                    invoice={i}
                    now={now}
                    active={i.id === openId}
                    checked={selected.has(i.id)}
                    onCheck={(v) =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (v) next.add(i.id);
                        else next.delete(i.id);
                        return next;
                      })
                    }
                    onOpen={() => {
                      url.setOpen(i.id);
                      if (window.matchMedia("(max-width: 1279px)").matches) setSheetOpen(true);
                    }}
                    menu={rowMenu}
                  />
                ))}
              </ul>
            )}
            </SwitchPanel>
            <div className="mt-auto flex items-center justify-between gap-3 px-2 pt-3">
              <p className="text-sm text-muted-foreground nums" aria-live="polite">
                {filtered.length === 0 ? "0 invoices" : `Showing ${page * PAGE + 1}–${Math.min(filtered.length, page * PAGE + PAGE)} of ${filtered.length}`}
              </p>
              <nav aria-label="Invoice pages" className="flex items-center gap-1">
                <button type="button" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)} className={iconButtonClass("sm", "size-9 hover:bg-muted")}>
                  <ChevronLeft aria-hidden />
                </button>
                <span className="px-1 text-sm nums">
                  {page + 1} / {pageCount}
                </span>
                <button type="button" aria-label="Next page" disabled={page >= pageCount - 1} onClick={() => setPage(page + 1)} className={iconButtonClass("sm", "size-9 hover:bg-muted")}>
                  <ChevronRight aria-hidden />
                </button>
              </nav>
            </div>
          </div>
          <div className="hidden rounded-2xl bg-white/[0.06] p-5 shadow-[inset_1px_1px_0_rgb(255_255_255/0.06)] xl:block">
            {openInvoice ? (
              <InvoiceDetailBody invoice={openInvoice} lk={lk} actions={actions} />
            ) : (
              <p className="text-sm text-muted-foreground">Pick an invoice on the left to see it here.</p>
            )}
          </div>
        </div>
      </section>

      {/* Below 1280px the detail opens in a sheet, with the same content as the side pane. */}
      {openInvoice && sheetOpen ? (
        <DetailSheet open onOpenChange={setSheetOpen} title={`# ${openInvoice.number}`} subtitle={openInvoice.customerName} status={<InvoiceStatusLabel status={openInvoice.status} />}>
          <InvoiceDetailBody invoice={openInvoice} lk={lk} actions={actions} inSheet />
        </DetailSheet>
      ) : null}

      <PrintPreview invoice={previewing} lk={lk} company={settings.data?.companyName ?? "Your company"} onClose={() => setPreviewing(null)} />

      {selected.size > 0 ? (
        <div role="region" aria-label="Bulk actions" className="fixed inset-x-3 bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-30 mx-auto flex w-fit items-center gap-1 rounded-full bg-ink py-2 pr-2 pl-4 whitespace-nowrap sm:gap-2 sm:pl-5 text-sm text-ink-foreground shadow-pop">
          <span className="pr-2 whitespace-nowrap nums">{selected.size} selected</span>
          <button type="button" className={bulkButtonClass} disabled={remind.isPending} onClick={() => remind.mutate([...selected])}>
            <BellRing aria-hidden />
            Send reminder
          </button>
          <button type="button" onClick={() => setSelected(new Set())} className="h-9 rounded-full px-3 pointer-coarse:h-11 text-sm text-ink-foreground/80 outline-none hover:text-ink-foreground focus-visible:ring-3 focus-visible:ring-ink-foreground/50">
            Clear
          </button>
        </div>
      ) : null}
    </>
  );
}

function InvoicesHeader({ onExport }: { onExport?: () => void }) {
  const [creating, setCreating] = useNewParam();
  const { persona } = useSession();
  const isSub = persona.role === "SUBCONTRACTOR";
  return (
    <>
      <PageHeader
        title={isSub ? "My invoices" : "Invoices"}
        description={isSub ? "What you’ll be paid for the jobs you finished, and when." : "Who owes you money, who is late, and how fast people pay. Customers have 14 days to pay."}
        actions={
          isSub ? null : (
            <>
              <SecondaryActions actions={[{ label: "Download list", icon: Download, disabled: !onExport, onSelect: () => onExport?.() }]} />
              <Button onClick={() => setCreating(true)}>
                <Plus aria-hidden />
                Create invoice
              </Button>
            </>
          )
        }
      />
      {isSub ? null : <CreateInvoiceSheet open={creating} onOpenChange={setCreating} />}
    </>
  );
}

function InvoicesSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-6">
      <span className="sr-only">Loading invoices…</span>
      <div className="grid gap-4 xl:grid-cols-[2.1fr_1fr]">
        <Skeleton className="h-56 rounded-(--radius-card-size) bg-card" />
        <Skeleton className="h-56 rounded-(--radius-card-size) bg-card" />
      </div>
      <Skeleton className="h-10 rounded-full bg-card" />
      <Skeleton className="h-[38rem] rounded-(--radius-card-size) bg-card" />
    </div>
  );
}

function InvoicesScreen() {
  const scope = useScope();
  const { persona } = useSession();
  const query = useQuery(queries.invoices(scope));
  const isSub = persona.role === "SUBCONTRACTOR";
  const withHeader = (node: ReactNode) => (
    <>
      <InvoicesHeader />
      {node}
    </>
  );
  return (
    <QueryView
      query={query}
      what="your invoices"
      isEmpty={(d) => d.length === 0}
      loading={withHeader(<InvoicesSkeleton />)}
      wrap={withHeader}
      empty={withHeader(
        <EmptyState
          icon={ReceiptText}
          title="No invoices yet"
          description={
            isSub
              ? "When you finish a job, the payment for it shows up here with the date you’ll be paid."
              : "A bill is made for you when a job is finished. Once it’s sent, you can see here when it gets paid."
          }
          action={isSub ? <LinkButton to="/jobs">See my jobs</LinkButton> : <LinkButton to="/invoices?new=1" variant="default">Create an invoice</LinkButton>}
          secondary={isSub ? undefined : <LinkButton to="/jobs?seg=done">See finished jobs</LinkButton>}
        />,
      )}
    >
      {(invoices) => <InvoicesWorkspace invoices={invoices} />}
    </QueryView>
  );
}

export default function InvoicesRoute() {
  return (
    <RouteGate routeId="invoices">
      <InvoicesScreen />
    </RouteGate>
  );
}
