import {
  type ColumnDef,
  type PaginationState,
  type Row,
  type RowData,
  type RowSelectionState,
  type SortingState,
  type Updater,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Columns3, SearchX, X } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { iconButtonClass } from "@/components/common/icon-button";
import { SwitchPanel } from "@/components/common/switch-panel";
import { EmptyState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { type Features, features } from "./features";
import { type Density, useColumnWidths, useDensity } from "./prefs";
import { PAGE_SIZES } from "./url-state";

type TRow<T extends RowData> = Row<Features, T>;

export interface DataTableProps<T extends RowData> {
  // `any` value type: columns of different cell types share one array.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<Features, T, any>[];
  data: T[];
  getRowId: (row: T) => string;
  /** Read by screen readers; says what the table lists. */
  caption: string;
  /** Plural noun for the footer and bulk bar: "leads". */
  noun: string;
  sorting: SortingState;
  onSortingChange: (updater: Updater<SortingState>) => void;
  pagination: PaginationState;
  onPaginationChange: (updater: Updater<PaginationState>) => void;
  /** Left of the toolbar: segment tabs. */
  segments?: ReactNode;
  /** Right of the toolbar: search and filters (the view menu is added after them). */
  filters?: ReactNode;
  /** When set, rows get checkboxes and selected rows show this floating bar. */
  bulkActions?: (selected: T[], clear: () => void) => ReactNode;
  /** Opens the row's detail. Rows become keyboard-focusable when set. */
  onRowClick?: (row: T) => void;
  /** Row id that is open in the detail pane, highlighted in the list. */
  activeRowId?: string | null;
  /** Mobile card for one row (below md). */
  renderCard: (row: T, actions: ReactNode) => ReactNode;
  /** Shown in the body when filters leave nothing. */
  onClearFilters: () => void;
  isFiltered: boolean;
  /** The active segment; the rows animate when it changes. */
  panelKey?: string;
  /** Segment values left to right, so the rows slide in the direction of travel. */
  panelOrder?: string[];
  /** Right-click (or Shift+F10 / the Menu key) menu for a row: ContextMenuItem elements. */
  rowMenu?: (row: T) => ReactNode;
}

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || Boolean(t.closest("input, textarea, select, [role=combobox]")));
const MIN_COL = 72;
const MAX_COL = 640;

/** Page buttons with ellipses: 1 … 4 5 6 … 12. */
function pageList(current: number, count: number): Array<number | "gap"> {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i);
  const set = new Set([0, count - 1, current - 1, current, current + 1].filter((p) => p >= 0 && p < count));
  const sorted = [...set].sort((a, b) => a - b);
  const out: Array<number | "gap"> = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - (sorted[i - 1] ?? p) > 1) out.push("gap");
    out.push(p);
  });
  return out;
}

const clampCol = (w: number) => Math.min(MAX_COL, Math.max(MIN_COL, Math.round(w)));

const isInteractive = (target: EventTarget | null) =>
  target instanceof HTMLElement && Boolean(target.closest("button, a, input, [role=checkbox], [role=menuitem]"));

/**
 * The list table used by every screen (modelled on the reference "Recent activities"
 * table): toolbar on one 36px baseline, a muted header band, 52px rows with hairline
 * dividers, a checkbox column, a ⋯ column, and a pagination footer. Below md it
 * renders each row as a card. Filtering happens before data reaches the table.
 */
export function DataTable<T extends RowData>(props: DataTableProps<T>) {
  const { columns, data, getRowId, caption, noun, sorting, onSortingChange, pagination, onPaginationChange } = props;
  const { segments, filters, bulkActions, onRowClick, activeRowId, renderCard, onClearFilters, isFiltered, panelKey, panelOrder, rowMenu } = props;
  const [density, setDensity] = useDensity();
  const [widths, setWidths] = useColumnWidths(caption);
  const sectionRef = useRef<HTMLElement | null>(null);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  // The user's own choices from the View menu; they win over the automatic hiding below.
  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({});
  const width = useWidth();
  const setWidthEl = width.ref;
  // Stable, so React doesn't detach/re-attach it (and set state) on every render.
  const sectionCallbackRef = useCallback(
    (el: HTMLElement | null) => {
      setWidthEl(el);
      sectionRef.current = el;
    },
    [setWidthEl],
  );
  // Rendered header widths, so every resize handle can report its column's current width (aria-valuenow).
  const [measured, setMeasured] = useState<Record<string, number>>({});
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const measure = () => {
      const next: Record<string, number> = {};
      section.querySelectorAll<HTMLElement>("th[data-col]").forEach((th) => {
        if (th.dataset.col) next[th.dataset.col] = Math.round(th.getBoundingClientRect().width);
      });
      setMeasured((prev) => {
        const keys = Object.keys(next);
        return keys.length === Object.keys(prev).length && keys.every((k) => prev[k] === next[k]) ? prev : next;
      });
    };
    const ro = new ResizeObserver(measure); // fires once on observe, then whenever the table resizes
    ro.observe(section);
    return () => ro.disconnect();
  }, [widths, columnVisibility, width.value]);
  const autoHidden: Record<string, boolean> = {};
  for (const c of columns) {
    const id = c.id ?? ("accessorKey" in c ? String(c.accessorKey) : undefined);
    const p = c.meta?.priority;
    if (id && width.value > 0 && ((p === 2 && width.value < 820) || (p === 3 && width.value < 1040))) autoHidden[id] = false;
  }
  const fresh = useFreshIds(data, getRowId);

  const table = useTable({
    features,
    columns,
    data,
    getRowId,
    state: { sorting, pagination, rowSelection, columnVisibility: { ...autoHidden, ...columnVisibility } },
    onSortingChange,
    onPaginationChange,
    onRowSelectionChange: setRowSelection,
    onColumnVisibilityChange: setColumnVisibility,
    enableRowSelection: Boolean(bulkActions),
    enableSortingRemoval: false,
    autoResetPageIndex: false,
  });

  const rows = table.getRowModel().rows;
  const total = table.getPrePaginatedRowModel().rows.length;
  const pageCount = Math.max(1, table.getPageCount());
  // A page past the end (rows removed, link from a bigger list) clamps to the last page.
  const pageIndex = Math.min(pagination.pageIndex, pageCount - 1);
  const from = total === 0 ? 0 : pageIndex * pagination.pageSize + 1;
  const to = Math.min(total, (pageIndex + 1) * pagination.pageSize);
  const selected = table.getSelectedRowModel().rows.map((r) => r.original);
  const clearSelection = () => table.resetRowSelection(true);
  const hideable = table.getAllLeafColumns().filter((c) => c.getCanHide() && c.columnDef.meta?.label);
  const leafCount = table.getVisibleLeafColumns().length + (bulkActions ? 1 : 0);

  const openRow = (row: TRow<T>) => (event: MouseEvent) => {
    if (!onRowClick || isInteractive(event.target)) return;
    onRowClick(row.original);
  };

  /** Row keys: j/k or arrows move, Enter opens, x selects, Shift+F10 or the Menu key opens the row menu. */
  const rowKeys = (row: TRow<T>) => (e: KeyboardEvent<HTMLTableRowElement>) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    const tr = e.currentTarget;
    const go = (el: Element | null) => {
      if (el instanceof HTMLElement && el.tabIndex >= 0) {
        e.preventDefault();
        el.focus();
      }
    };
    if (e.key === "j" || e.key === "ArrowDown") go(tr.nextElementSibling);
    else if (e.key === "k" || e.key === "ArrowUp") go(tr.previousElementSibling);
    else if (e.key === "Enter" && onRowClick) onRowClick(row.original);
    else if (e.key === "x" && bulkActions) {
      e.preventDefault();
      row.toggleSelected();
    } else if (rowMenu && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      e.preventDefault();
      const r = tr.getBoundingClientRect();
      tr.dispatchEvent(new globalThis.MouseEvent("contextmenu", { bubbles: true, clientX: r.left + 48, clientY: r.top + r.height / 2 }));
    }
  };

  // Page keys while no field has focus: "/" jumps to search, j/k start at the first row.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector("[role=dialog], [role=menu]")) return;
      const section = sectionRef.current;
      if (!section || section.offsetParent === null) return;
      if (e.key === "/") {
        const input = section.querySelector<HTMLInputElement>("[data-table-search]");
        if (input) {
          e.preventDefault();
          input.focus();
          input.select();
        }
      } else if ((e.key === "j" || e.key === "k") && !(e.target instanceof HTMLElement && e.target.closest("tbody"))) {
        const first = section.querySelector<HTMLElement>("tbody tr[tabindex]");
        if (first) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /** Drag a header's right edge to resize; arrows on the focused handle do the same; double-click resets. */
  const startResize = (id: string) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget.closest("th");
    if (!th) return;
    const x0 = e.clientX;
    const w0 = th.getBoundingClientRect().width;
    const onMove = (ev: PointerEvent) => setWidths((w) => ({ ...w, [id]: clampCol(w0 + ev.clientX - x0) }));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const resizeKeys = (id: string) => (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const current = widths[id] ?? e.currentTarget.closest("th")?.getBoundingClientRect().width ?? 120;
    setWidths((w) => ({ ...w, [id]: clampCol(current + (e.key === "ArrowLeft" ? -16 : 16)) }));
  };
  const resetWidth = (id: string) => setWidths(({ [id]: _drop, ...rest }) => rest);

  const bodyEmpty = rows.length === 0;

  return (
    <section
      ref={sectionCallbackRef}
      aria-label={caption}
      className="surface-card flex min-w-0 flex-col gap-4 p-5 sm:p-6"
    >
      {/* Toolbar: one row, every control 36px, wraps cleanly on narrow screens. */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">{segments}</div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {filters}
          <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="hidden md:inline-flex">
                  <Columns3 aria-hidden />
                  Columns
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {hideable.length ? <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Show these columns</DropdownMenuLabel> : null}
                {hideable.map((column) => (
                  <DropdownMenuCheckboxItem
                    key={column.id}
                    checked={column.getIsVisible()}
                    onCheckedChange={(v) => column.toggleVisibility(Boolean(v))}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {column.columnDef.meta?.label}
                  </DropdownMenuCheckboxItem>
                ))}
                {hideable.length ? <DropdownMenuSeparator /> : null}
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Row spacing</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={density} onValueChange={(v) => setDensity(v as Density)}>
                  <DropdownMenuRadioItem value="roomy" onSelect={(e) => e.preventDefault()}>
                    Roomy
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="compact" onSelect={(e) => e.preventDefault()}>
                    Compact
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                {Object.keys(widths).length ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuCheckboxItem checked={false} onCheckedChange={() => setWidths({})}>
                      Reset column widths
                    </DropdownMenuCheckboxItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
        </div>
      </div>

      {/* Rows cross-fade (and the card eases to the new height) when the segment changes. */}
      <SwitchPanel value={panelKey ?? "all"} order={panelOrder}>
      {/* Desktop table */}
      {/* If the card is still too narrow, the table scrolls inside it (first column pinned), never the page. */}
      <div className="relative hidden max-h-[max(24rem,calc(100svh-14rem))] overflow-auto overscroll-x-contain md:block">
        <table className="w-full min-w-[40rem] table-fixed border-separate border-spacing-0 text-sm">
          <caption className="sr-only">{caption}</caption>
          <colgroup>
            {bulkActions ? <col style={{ width: "3rem" }} /> : null}
            {table.getVisibleLeafColumns().map((column) => (
              <col key={column.id} style={widths[column.id] ? { width: widths[column.id] } : column.columnDef.meta?.width ? { width: column.columnDef.meta.width } : undefined} />
            ))}
          </colgroup>
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {bulkActions ? (
                  <th scope="col" className="sticky top-0 left-0 z-20 h-10 rounded-l-lg bg-muted pl-4 text-left align-middle">
                    <Checkbox
                      aria-label={`Select all ${noun} on this page`}
                      checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? "indeterminate" : false}
                      onCheckedChange={(v) => table.toggleAllPageRowsSelected(v === true)}
                      disabled={rows.length === 0}
                    />
                  </th>
                ) : null}
                {group.headers.map((header, i) => {
                  const meta = header.column.columnDef.meta;
                  const align = meta?.align ?? "left";
                  const sorted = header.column.getIsSorted();
                  const canSort = header.column.getCanSort();
                  const first = i === 0 && !bulkActions;
                  const last = i === group.headers.length - 1;
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      data-col={header.column.id}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : canSort ? "none" : undefined}
                      className={cn(
                        "group/th sticky top-0 z-[5] h-10 bg-muted px-3 align-middle text-[13px] font-normal whitespace-nowrap text-muted-foreground",
                        align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left",
                        first && "left-0 z-20 rounded-l-lg pl-4",
                        i === 0 && bulkActions && "left-12 z-20",
                        last && "rounded-r-lg pr-4",
                      )}
                    >
                      {!last && meta?.label ? (
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={`Resize the ${meta.label} column`}
                          aria-valuenow={clampCol(widths[header.column.id] ?? measured[header.column.id] ?? 160)}
                          aria-valuemin={MIN_COL}
                          aria-valuemax={MAX_COL}
                          tabIndex={0}
                          title="Drag to resize, double-click to reset"
                          onPointerDown={startResize(header.column.id)}
                          onKeyDown={resizeKeys(header.column.id)}
                          onDoubleClick={() => resetWidth(header.column.id)}
                          className="absolute inset-y-2 right-0 z-[1] w-2 cursor-col-resize rounded-full outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-transparent after:transition-colors hover:after:bg-foreground/40 focus-visible:after:w-0.5 focus-visible:after:bg-ring group-hover/th:after:bg-border"
                        />
                      ) : null}
                      {header.isPlaceholder ? null : canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className={cn(
                            "group/sort -mx-1.5 inline-flex h-7 items-center gap-1 rounded-md px-1.5 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
                            align === "right" && "flex-row-reverse",
                            sorted && "text-foreground",
                          )}
                        >
                          <table.FlexRender header={header} />
                          <span aria-hidden className="grid size-3.5 place-items-center [&_svg]:block [&_svg]:size-3.5">
                            {sorted === "asc" ? (
                              <ArrowUp />
                            ) : sorted === "desc" ? (
                              <ArrowDown />
                            ) : (
                              <ChevronsUpDown className="opacity-0 transition-opacity group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100" />
                            )}
                          </span>
                        </button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {bodyEmpty ? (
              <tr>
                <td colSpan={leafCount} className="py-14">
                  <FilteredEmpty noun={noun} isFiltered={isFiltered} onClearFilters={onClearFilters} />
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const isActive = activeRowId === row.id;
                const tr = (
                  <tr
                    key={row.id}
                    data-new={fresh.has(row.id) ? "" : undefined}
                    data-state={row.getIsSelected() ? "selected" : undefined}
                    aria-selected={bulkActions ? row.getIsSelected() : undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={openRow(row)}
                    onKeyDown={rowKeys(row)}
                    className={cn(
                      density === "compact" ? "h-10 [&_[data-slot=avatar]]:size-6" : "h-14",
                      "group/row outline-none [&>td]:border-b [&>td]:border-border [&>td]:bg-(--row-bg) [&>td]:transition-colors last:[&>td]:border-b-0",
                      "hover:[&>td]:bg-(--row-hover) hover:[&>td:first-child]:shadow-[inset_3px_0_0_var(--edge-hover)] data-[state=selected]:[&>td]:bg-(--row-selected) data-[state=selected]:[&>td:first-child]:shadow-[inset_3px_0_0_var(--primary)] focus-visible:[&>td]:bg-(--row-hover) focus-visible:[&>td:first-child]:shadow-[inset_3px_0_0_var(--ring)] [&>td:first-child]:transition-shadow",
                      onRowClick && "cursor-pointer",
                      isActive && "[&>td]:bg-(--row-selected) [&>td:first-child]:shadow-[inset_3px_0_0_var(--primary)]",
                    )}
                  >
                    {bulkActions ? (
                      <td className="sticky left-0 z-[1] bg-(--row-bg) pl-4 align-middle">
                        <Checkbox
                          aria-label={`Select ${row.id}`}
                          checked={row.getIsSelected()}
                          onClick={(e) => {
                            e.stopPropagation();
                            row.getToggleSelectedHandler()(e);
                          }}
                        />
                      </td>
                    ) : null}
                    {row.getVisibleCells().map((cell, i, all) => {
                      const align = cell.column.columnDef.meta?.align ?? "left";
                      return (
                        <td
                          key={cell.id}
                          className={cn(
                            "overflow-hidden px-3 align-middle",
                            align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left",
                            i === 0 && "sticky z-[1] bg-(--row-bg)",
                            i === 0 && (bulkActions ? "left-12" : "left-0 pl-4"),
                            i === all.length - 1 && "pr-4",
                          )}
                        >
                          <table.FlexRender cell={cell} />
                        </td>
                      );
                    })}
                  </tr>
                );
                return rowMenu ? (
                  <ContextMenu key={row.id}>
                    <ContextMenuTrigger asChild>{tr}</ContextMenuTrigger>
                    <ContextMenuContent className="w-56">{rowMenu(row.original)}</ContextMenuContent>
                  </ContextMenu>
                ) : (
                  tr
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <div className="md:hidden">
        {bodyEmpty ? (
          <div className="py-10">
            <FilteredEmpty noun={noun} isFiltered={isFiltered} onClearFilters={onClearFilters} />
          </div>
        ) : (
          <ul className="flex flex-col gap-2" aria-label={caption}>
            {rows.map((row) => {
              const actionsCell = row.getVisibleCells().find((c) => c.column.id === "actions");
              return (
                <li key={row.id} data-new={fresh.has(row.id) ? "" : undefined} className="rounded-xl">
                  {renderCard(row.original, actionsCell ? <table.FlexRender cell={actionsCell} /> : null)}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      </SwitchPanel>

      {/* Footer: count, page size, pager. */}
      {total > 0 ? (
        <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground nums" aria-live="polite">
            Showing <span className="text-foreground">{from}–{to}</span> of <span className="text-foreground">{total}</span> {noun}
          </p>
          <div className="flex items-center gap-4">
            <div className="hidden items-center gap-2 sm:flex">
              <span className="text-sm text-muted-foreground" id={`${noun}-size`}>
                Per page
              </span>
              <Select value={String(pagination.pageSize)} onValueChange={(v) => table.setPagination({ pageIndex: 0, pageSize: Number(v) })}>
                <SelectTrigger aria-labelledby={`${noun}-size`} className="h-9! w-18 rounded-lg border-border bg-card">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {PAGE_SIZES.map((s) => (
                    <SelectItem key={s} value={String(s)}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <nav aria-label={`${caption} pages`} className="ml-auto flex items-center gap-1">
              <button
                type="button"
                aria-label="Previous page"
                disabled={pageIndex === 0}
                onClick={() => table.setPageIndex(pageIndex - 1)}
                className={iconButtonClass("sm", "size-9 rounded-lg border border-border bg-card hover:bg-muted [&_svg]:size-4")}
              >
                <ChevronLeft aria-hidden />
              </button>
              {pageList(pageIndex, pageCount).map((p, i) =>
                p === "gap" ? (
                  <span key={`gap-${i}`} aria-hidden className="grid size-9 place-items-center text-sm text-muted-foreground">
                    …
                  </span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    aria-label={`Page ${p + 1}`}
                    aria-current={p === pageIndex ? "page" : undefined}
                    onClick={() => table.setPageIndex(p)}
                    className={cn(
                      "hidden size-9 place-items-center rounded-lg text-sm leading-none outline-none nums focus-visible:ring-3 focus-visible:ring-ring/50 sm:grid",
                      p === pageIndex ? "bg-ink text-ink-foreground" : "text-foreground hover:bg-muted",
                    )}
                  >
                    {p + 1}
                  </button>
                ),
              )}
              <span className="px-2 text-sm text-muted-foreground nums sm:hidden">
                {pageIndex + 1} / {pageCount}
              </span>
              <button
                type="button"
                aria-label="Next page"
                disabled={pageIndex >= pageCount - 1}
                onClick={() => table.setPageIndex(pageIndex + 1)}
                className={iconButtonClass("sm", "size-9 rounded-lg border border-border bg-card hover:bg-muted [&_svg]:size-4")}
              >
                <ChevronRight aria-hidden />
              </button>
            </nav>
          </div>
        </div>
      ) : null}

      {/* Floating bulk bar on selection. */}
      {bulkActions && selected.length > 0 ? (
        <div
          role="region"
          aria-label="Bulk actions"
          className="fixed bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full bg-ink py-2 pr-2 pl-5 text-sm text-ink-foreground shadow-pop animate-in fade-in-0 slide-in-from-bottom-2"
        >
          <span className="pr-2 whitespace-nowrap nums">
            {selected.length} selected
          </span>
          {bulkActions(selected, clearSelection)}
          <button
            type="button"
            aria-label="Clear selection"
            onClick={clearSelection}
            className={iconButtonClass("sm", "text-ink-foreground/80 hover:bg-ink-foreground/15 hover:text-ink-foreground")}
          >
            <X aria-hidden />
          </button>
        </div>
      ) : null}
    </section>
  );
}

function FilteredEmpty({ noun, isFiltered, onClearFilters }: { noun: string; isFiltered: boolean; onClearFilters: () => void }) {
  return (
    <EmptyState
      size="panel"
      icon={SearchX}
      title={`No ${noun} match`}
      description="Nothing fits the search or filters you chose. Try a different word, or clear them to see everyone again."
      action={
        isFiltered ? (
          <Button variant="outline" size="sm" className="h-10 rounded-full px-4" onClick={onClearFilters}>
            Clear filters
          </Button>
        ) : undefined
      }
    />
  );
}

/** Width of the table's card, so columns can give way by priority as it narrows. */
function useWidth(): { ref: (el: HTMLElement | null) => void; value: number } {
  const [value, setValue] = useState(0);
  const [el, setEl] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setValue(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return { ref: setEl, value };
}

/**
 * Ids that arrived since the previous data (a live update), so those rows can slide
 * in with a brief wash. The first render marks nothing. Cleared after the animation.
 */
function useFreshIds<T>(data: T[], getRowId: (row: T) => string): Set<string> {
  const [prev, setPrev] = useState(data);
  const [known, setKnown] = useState(() => new Set(data.map(getRowId)));
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  if (data !== prev) {
    setPrev(data);
    const ids = data.map(getRowId);
    const added = ids.filter((id) => !known.has(id));
    setKnown(new Set([...known, ...ids]));
    if (added.length > 0 && added.length <= 5) setFresh(new Set(added));
  }
  const timer = useRef(0);
  useEffect(() => {
    if (fresh.size === 0) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setFresh(new Set()), 2600);
    return () => window.clearTimeout(timer.current);
  }, [fresh]);
  return fresh;
}
