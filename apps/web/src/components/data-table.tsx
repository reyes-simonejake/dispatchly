import { type ColumnDef, type RowData, useTable } from "@tanstack/react-table";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { features, type Features } from "./data-table-columns";

interface DataTableProps<T extends RowData> {
  // `any` value type: columns of different cell types share one array.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<Features, T, any>[];
  data: T[];
  /** Read by screen readers; describes what the table lists. */
  caption: string;
  getRowId: (row: T) => string;
}

/**
 * A table on a white card from md up; below that each row becomes a stacked card
 * (label/value pairs) so nothing scrolls sideways at 375px.
 */
export function DataTable<T extends RowData>({ columns, data, caption, getRowId }: DataTableProps<T>) {
  const table = useTable({ features, columns, data, getRowId });
  const rows = table.getRowModel().rows;

  return (
    <>
      <div className="surface-card hidden px-2 py-1 md:block">
        <Table>
          <TableCaption className="sr-only">{caption}</TableCaption>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id} className="border-b-0 hover:bg-transparent">
                {group.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    scope="col"
                    className={cn("h-10 text-xs font-medium text-muted-foreground", header.column.columnDef.meta?.numeric && "text-right")}
                  >
                    {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id} className="border-b-0 hover:bg-muted [&>td:first-child]:rounded-l-xl [&>td:last-child]:rounded-r-xl">
                {row.getAllCells().map((cell) => (
                  <TableCell key={cell.id} className={cn("py-3", cell.column.columnDef.meta?.numeric && "text-right tabular-nums")}>
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul className="flex flex-col gap-2 md:hidden" aria-label={caption}>
        {rows.map((row) => {
          const [first, ...rest] = row.getAllCells();
          return (
            <li key={row.id} className="surface-card flex flex-col gap-2 p-4">
              {first ? (
                <div className="text-base">
                  <table.FlexRender cell={first} />
                </div>
              ) : null}
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                {rest.map((cell) => {
                  const header = cell.column.columnDef.header;
                  return (
                    <div key={cell.id} className="contents">
                      <dt className="text-muted-foreground">{typeof header === "string" ? header : cell.column.id}</dt>
                      <dd className={cn("min-w-0 text-right", cell.column.columnDef.meta?.numeric && "tabular-nums")}>
                        <table.FlexRender cell={cell} />
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </li>
          );
        })}
      </ul>
    </>
  );
}
