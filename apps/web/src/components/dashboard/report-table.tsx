import { ArrowDown, ArrowDownUp, ArrowUp, ChevronsUpDown, Download } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { downloadCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";

export interface Column<T> {
  key: string;
  header: string;
  align?: "right";
  /** Width of the column in the table, e.g. "18%". */
  width?: string;
  cell: (row: T) => ReactNode;
  /** Set to make the column sortable. null always sorts last. */
  sort?: (row: T) => number | string | null;
  /** What goes in the file, one entry per heading in `csvHeader` (defaults to the column's own heading). */
  csv?: (row: T) => Array<string | number | null>;
  csvHeader?: string[];
}

type Sort = { key: string; desc: boolean };

function sorted<T>(rows: T[], columns: Column<T>[], sort: Sort | null): T[] {
  const by = columns.find((c) => c.key === sort?.key)?.sort;
  if (!sort || !by) return rows;
  return [...rows].sort((a, b) => {
    const x = by(a);
    const y = by(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const order = typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y)) : x - y;
    return sort.desc ? -order : order;
  });
}

/**
 * A report's rows: a sortable table where there is room, one card per row where there is not (the first column names
 * the card), and the same rows as a CSV file in the order on screen.
 */
export function ReportTable<T>({ caption, columns, rows, rowKey, initialSort, csvName, toolbar, empty = "Nothing to show for these filters.", dense = false }: { caption: string; columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; initialSort?: Sort; csvName: string; toolbar?: ReactNode; empty?: ReactNode; /** A few short columns: stay a table however narrow, with less padding. */ dense?: boolean }) {
  const [sort, setSort] = useState<Sort | null>(initialSort ?? null);
  const list = sorted(rows, columns, sort);
  const [first, ...rest] = columns as [Column<T>, ...Column<T>[]];
  const sortable = columns.filter((c) => c.sort);
  const toggle = (c: Column<T>) => setSort((s) => (s?.key === c.key ? { key: c.key, desc: !s.desc } : { key: c.key, desc: c !== first }));
  const exportRows = () => {
    const inFile = columns.filter((c) => c.csv);
    downloadCsv(
      csvName,
      inFile.flatMap((c) => c.csvHeader ?? [c.header]),
      list.map((r) => inFile.flatMap((c) => c.csv?.(r) ?? [])),
    );
  };
  return (
    <div className="@container grid min-w-0 grid-cols-1 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 max-@[46rem]:w-full">{toolbar}</div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 max-@[46rem]:w-full">
          {!dense && sortable.length > 1 && list.length > 1 ? (
            <Select value={sort?.key ?? ""} onValueChange={(key) => setSort({ key, desc: key !== first.key })}>
              <SelectTrigger aria-label="Sort by" className="min-w-0 grow rounded-full bg-card [&>[data-slot=select-value]]:mr-auto @[46rem]:hidden pointer-coarse:min-h-11">
                <ArrowDownUp aria-hidden />
                <SelectValue placeholder="Sort by" />
              </SelectTrigger>
              <SelectContent>
                {sortable.map((c) => (
                  <SelectItem key={c.key} value={c.key}>
                    {c.header}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Button variant="outline" size="sm" className="ml-auto h-9 shrink-0 rounded-full px-3.5" onClick={exportRows} disabled={list.length === 0}>
            <Download aria-hidden />
            Download CSV
            <span className="sr-only"> of {caption.toLowerCase()}</span>
          </Button>
        </div>
      </div>
      {list.length === 0 ? (
        <p className="rounded-xl bg-muted px-4 py-8 text-center text-sm text-muted-foreground">{empty}</p>
      ) : (
        <>
          <table className={cn("w-full table-fixed border-separate border-spacing-0", dense ? "text-xs [&_td]:px-1.5! [&_th]:px-1.5!" : "hidden text-sm @[46rem]:table")}>
            <caption className="sr-only">{caption}</caption>
            <colgroup>
              {columns.map((c) => (
                <col key={c.key} style={c.width ? { width: c.width } : undefined} />
              ))}
            </colgroup>
            <thead>
              <tr className="text-xs text-muted-foreground [&>th]:h-10 [&>th]:bg-muted [&>th:first-child]:rounded-l-xl [&>th:last-child]:rounded-r-xl">
                {columns.map((c) => {
                  const on = sort?.key === c.key;
                  const Icon = !on ? ChevronsUpDown : sort.desc ? ArrowDown : ArrowUp;
                  return (
                    <th key={c.key} scope="col" aria-sort={on ? (sort.desc ? "descending" : "ascending") : undefined} className={cn("px-3 font-normal", c.align === "right" ? "text-right" : "text-left")}>
                      {c.sort ? (
                        <button type="button" onClick={() => toggle(c)} className={cn("-mx-1.5 inline-flex h-8 max-w-full items-center gap-1 rounded-full px-1.5 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50", on && "font-medium text-foreground", c.align === "right" && "flex-row-reverse")}>
                          <span className={cn("leading-tight", c.align === "right" ? "text-right" : "text-left")}>{c.header}</span>
                          <Icon aria-hidden className="size-3.5 shrink-0" />
                        </button>
                      ) : (
                        c.header
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={rowKey(r)} className="[&>*]:border-b [&>*]:border-border [&>*]:px-3 [&>*]:py-3 [&>*]:align-middle [&>*]:transition-colors last:[&>*]:border-b-0 hover:[&>*]:bg-(--row-hover)">
                  <th scope="row" className="text-left font-normal break-words">
                    {first.cell(r)}
                  </th>
                  {rest.map((c) => (
                    <td key={c.key} className={cn("nums", c.align === "right" && "text-right")}>
                      {c.cell(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <ul aria-label={caption} className={cn("grid grid-cols-1 gap-2 @[46rem]:hidden", dense && "hidden")}>
            {list.map((r) => (
              <li key={rowKey(r)} className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-border bg-(--row-bg) p-4">
                <div className="min-w-0 text-[15px] font-medium break-words">{first.cell(r)}</div>
                <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3">
                  {rest.map((c) => (
                    <div key={c.key} className="grid min-w-0 content-start gap-0.5 has-[[data-wide]]:col-span-2">
                      <dt className="text-xs text-muted-foreground">{c.header}</dt>
                      <dd className="min-w-0 text-sm break-words nums">{c.cell(r)}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** A figure with a quiet second line under it. */
export function Figure({ main, sub }: { main: ReactNode; sub?: ReactNode }) {
  return (
    <span className="grid gap-0.5">
      <span>{main}</span>
      {sub ? <span className="text-xs text-muted-foreground">{sub}</span> : null}
    </span>
  );
}

/** A bar for comparing one figure down a column. Decoration only: the figure is written beside it. */
export function Bar({ share, tone = "ink" }: { share: number; tone?: "ink" | "lime" }) {
  return (
    <span aria-hidden className="block h-2 w-full overflow-hidden rounded-full bg-muted">
      <span
        className={cn("block h-full origin-left rounded-full transition-transform duration-500 ease-(--ease-out-soft) motion-reduce:transition-none", tone === "ink" ? "bg-foreground" : "dot-accent")}
        style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }}
      />
    </span>
  );
}
