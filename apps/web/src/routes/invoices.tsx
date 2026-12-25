import type { Invoice, InvoiceDetail } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Download, ReceiptText } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { queries } from "@/api/queries";
import { BillingTabs } from "@/components/billing/billing-tabs";
import { SecondaryActions } from "@/components/header-actions";
import { SwitchPanel } from "@/components/common/switch-panel";
import { FilterSelect, SearchInput, SegmentTabs } from "@/components/data-table/toolbar";
import { useTableUrlState } from "@/components/data-table/url-state";
import { PageRange, Pager } from "@/components/data-table/pager";
import { DetailSheet } from "@/components/detail-sheet";
import { InvoiceDetailBody } from "@/components/invoices/invoice-detail";
import { InvoiceRow } from "@/components/invoices/invoice-row";
import { PrintPreview } from "@/components/invoices/print-preview";
import { byNeedsYou, inSeg, type Seg, SEG_LABEL, SEG_TITLE, SEGS } from "@/components/invoices/shared";
import { Summary } from "@/components/invoices/summary";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { InvoiceStatusLabel } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadCsv } from "@/lib/csv";
import { CSV_CURRENCY, formatDay, moneyForCsv } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { useScope, useSession } from "@/lib/session";
import { useMediaQuery } from "@/lib/use-media-query";
import { useNow } from "@/lib/use-now";
import { RouteGate } from "./route-gate";

/*
 * Invoices (managers only): a summary strip, then the dark list → detail workspace. Invoices are made from a finished job
 * (Jobs → open a finished job → Create invoice), so this screen reads, sends and voids; it never types a price.
 * The list is read whole (up to 500, newest first) so search, tabs and counts always agree with what is on screen.
 */
const PAGE = 8;

const STATUS_WORDS: Record<Invoice["status"], string> = { DRAFT: "Draft (not sent)", SENT: "Sent", PART_PAID: "Part paid", PAID: "Paid", VOID: "Void" };

function InvoicesWorkspace({ invoices, everything }: { invoices: Invoice[]; everything: Invoice[] }) {
  const { cityScope } = useSession();
  const lk = useLookups();
  const now = useNow();
  const url = useTableUrlState({ defaultSort: { id: "newest", desc: true } });
  const city = url.filter("city");
  const seg = (SEGS as string[]).includes(url.segment) ? (url.segment as Seg) : "all";
  const [sheetOpen, setSheetOpen] = useState(false);
  // Beside the list the first invoice is open by default; on a phone nothing is until you tap one.
  const wide = useMediaQuery("(min-width: 1280px)");
  const [previewing, setPreviewing] = useState<InvoiceDetail | null>(null);

  // The words in the search box are the server's to match (number, name, job); the city is narrowed here.
  const searched = useMemo(() => invoices.filter((i) => city === null || i.cityId === city), [invoices, city]);
  const filtered = useMemo(() => searched.filter((i) => inSeg(i, seg)).sort(byNeedsYou), [searched, seg]);
  const counts = (s: Seg) => searched.filter((i) => inSeg(i, s)).length;

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE));
  const page = Math.min(url.pagination.pageIndex, pageCount - 1);
  const rows = filtered.slice(page * PAGE, page * PAGE + PAGE);
  const openId = url.open ?? rows[0]?.id ?? null;
  const open = invoices.find((i) => i.id === openId);
  const activeFilters = [url.q, city, seg !== "all" ? seg : null].filter(Boolean).length;
  const setPage = (p: number) => url.onPaginationChange({ pageIndex: p, pageSize: url.pagination.pageSize });
  const showSegment = (s: Seg) => {
    url.setSegment(s);
    document.getElementById("invoice-list")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  };

  function exportCsv() {
    downloadCsv(
      `invoices-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Invoice", "Customer", "City", "Status", "Overdue", "Sent", "Due", "Paid", `Total (${CSV_CURRENCY})`, `Paid so far (${CSV_CURRENCY})`],
      filtered.map((i) => [i.number, i.customerName, lk.city(i.cityId), STATUS_WORDS[i.status], i.isOverdue ? "Yes" : "No", i.issuedAt ? formatDay(i.issuedAt) : "", i.dueAt ? formatDay(i.dueAt) : "", i.paidAt ? formatDay(i.paidAt) : "", moneyForCsv(i.totalMinor), moneyForCsv(i.paidMinor)]),
    );
    toast.success(`Downloaded ${filtered.length} ${filtered.length === 1 ? "invoice" : "invoices"}`);
  }

  return (
    <>
      <InvoicesHeader onExport={exportCsv} />
      {/* The summary is about the whole book, so it does not move while you search; only the list below does. */}
      <Summary invoices={everything} now={now} seg={seg} onShow={showSegment} />

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-40 sm:flex-none sm:basis-auto">
          <SearchInput value={url.q} onChange={url.setQ} label="Search by number, name or job" placeholder="Search invoices…" maxLength={100} />
        </div>
        {cityScope === null ? <FilterSelect label="City" value={city} onChange={(v) => url.setFilter("city", v)} anyLabel="All cities" options={lk.cities.map((c) => ({ value: c.id, label: c.name }))} className="w-36 sm:w-44" /> : null}
        {activeFilters > 0 ? (
          <Button variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={url.clearFilters}>
            Clear filters ({activeFilters})
          </Button>
        ) : null}
      </div>

      <section id="invoice-list" aria-label={SEG_TITLE[seg]} className="theme-dark glass-smoke scroll-mt-24 rounded-(--radius-card-size) p-3 text-foreground sm:p-6">
        <div className="flex flex-col gap-3 px-1.5 pb-3 pt-1 sm:px-0 sm:pb-4 sm:pt-0 md:flex-row md:items-center md:justify-between">
          <h2 className="text-base font-normal sm:text-lg">{SEG_TITLE[seg]}</h2>
          <SegmentTabs label="Show invoices" noun={["invoice", "invoices"]} value={seg} onChange={url.setSegment} segments={SEGS.map((s) => ({ value: s, label: SEG_LABEL[s], count: counts(s) }))} />
        </div>
        <div className="grid gap-3 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)]">
          <div className="flex flex-col xl:min-h-[34rem]">
            <SwitchPanel value={seg} order={SEGS}>
              {rows.length === 0 ? (
                <div className="grid min-h-64 flex-1 place-items-center rounded-xl bg-muted p-8 text-center">
                  <div className="grid max-w-xs gap-2">
                    <p className="font-medium">{seg === "all" && !url.q && !city ? "No invoices yet" : "No invoices match"}</p>
                    <p className="text-sm text-muted-foreground">{seg === "all" && !url.q && !city ? "Invoices start from a finished job." : "Try another search, or pick a different tab above."}</p>
                  </div>
                </div>
              ) : (
                <ul
                  className="flex flex-col gap-1"
                  aria-label="Invoices"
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
                      active={i.id === openId && (wide || sheetOpen)}
                      onOpen={() => {
                        url.setOpen(i.id);
                        if (window.matchMedia("(max-width: 1279px)").matches) setSheetOpen(true);
                      }}
                    />
                  ))}
                </ul>
              )}
            </SwitchPanel>
            <div className="mt-auto flex min-h-14 flex-wrap items-center justify-between gap-3 px-2 pt-3">
              <PageRange from={filtered.length === 0 ? 0 : page * PAGE + 1} to={Math.min(filtered.length, page * PAGE + PAGE)} total={filtered.length} noun="invoices" />
              <Pager label="Invoice pages" pageIndex={page} pageCount={pageCount} onPageChange={setPage} />
            </div>
          </div>
          <div className="hidden rounded-2xl bg-white/[0.06] p-5 shadow-[inset_1px_1px_0_rgb(255_255_255/0.06)] xl:block">
            {open ? <InvoiceDetailBody key={open.id} invoiceId={open.id} lk={lk} onPreview={setPreviewing} /> : <p className="text-sm text-muted-foreground">Pick an invoice on the left to see it here.</p>}
          </div>
        </div>
      </section>

      {/* Below 1280px the detail opens in a sheet, with the same content as the side pane. */}
      {open && sheetOpen ? (
        <DetailSheet open onOpenChange={setSheetOpen} title={open.number} subtitle={`${open.customerName}, ${lk.city(open.cityId)}`} status={<InvoiceStatusLabel status={open.status} overdue={open.isOverdue} />}>
          <InvoiceDetailBody key={open.id} invoiceId={open.id} lk={lk} onPreview={setPreviewing} inSheet />
        </DetailSheet>
      ) : null}

      <PrintPreview invoice={previewing} company={previewing?.companyName ?? null} city={previewing ? lk.city(previewing.cityId) : ""} onClose={() => setPreviewing(null)} />
    </>
  );
}

function InvoicesHeader({ onExport }: { onExport?: () => void }) {
  return (
    <>
      <BillingTabs />
      <header className="flex items-center justify-between gap-3 sm:items-end">
        <div className="min-w-0">
          <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] sm:text-[2rem]">Invoices</h1>
          {/* A phone keeps the title and the one action; the explanation is for the wider screens. */}
          <p className="mt-1.5 hidden max-w-[65ch] text-sm text-muted-foreground text-pretty sm:block">Bills made from finished jobs: who owes you, who is late and what is still a draft.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <SecondaryActions actions={[{ label: "Download list", icon: Download, disabled: !onExport, onSelect: () => onExport?.() }]} />
          <LinkButton to="/jobs?seg=done" variant="default">
            Invoice a job
          </LinkButton>
        </div>
      </header>
    </>
  );
}

function InvoicesSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-6">
      <span className="sr-only">Loading invoices…</span>
      <Skeleton className="h-44 rounded-(--radius-card-size) bg-card lg:h-36" />
      <Skeleton className="h-10 rounded-full bg-card" />
      <div className="theme-dark glass-smoke grid gap-1 rounded-(--radius-card-size) p-3 sm:p-6">
        <Skeleton className="mb-2 h-5 w-32 rounded-md" />
        <Skeleton className="mb-3 h-9 rounded-full" />
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex h-[4.75rem] items-center justify-between gap-6 px-3">
            <div className="grid gap-2">
              <Skeleton className="h-4 w-28 rounded-md" />
              <Skeleton className="h-3 w-36 rounded-md" />
              <Skeleton className="h-3 w-20 rounded-md" />
            </div>
            <div className="grid justify-items-end gap-2">
              <Skeleton className="h-4 w-20 rounded-md" />
              <Skeleton className="h-3 w-10 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function InvoicesScreen() {
  const scope = useScope();
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  const query = useQuery(queries.invoices(scope, q));
  // Same key (so one request) when nothing is typed.
  const whole = useQuery(queries.invoices(scope));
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
      isEmpty={(d) => d.items.length === 0 && q.trim() === ""}
      loading={withHeader(<InvoicesSkeleton />)}
      wrap={withHeader}
      empty={withHeader(
        <EmptyState
          icon={ReceiptText}
          title="No invoices yet"
          description="An invoice is made from a finished job. Open one in Jobs and choose Create invoice. It starts as a draft you can check before sending."
          action={
            <LinkButton to="/jobs?seg=done" variant="default">
              See finished jobs
            </LinkButton>
          }
        />,
      )}
    >
      {(invoices) => <InvoicesWorkspace invoices={invoices.items} everything={whole.data?.items ?? invoices.items} />}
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
