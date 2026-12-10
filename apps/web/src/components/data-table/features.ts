import {
  type CellData,
  columnVisibilityFeature,
  createColumnHelper,
  createPaginatedRowModel,
  createSortedRowModel,
  rowPaginationFeature,
  type RowData,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  type TableFeatures,
  tableFeatures,
} from "@tanstack/react-table";

declare module "@tanstack/react-table" {
  // Declaration merging must repeat the library's exact signature.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<in out TFeatures extends TableFeatures, in out TData extends RowData, TValue extends CellData = CellData> {
    /** Numbers and money align right so digits line up; header follows the cell. */
    align?: "left" | "right" | "center";
    /** Fixed column width (CSS length). Unset columns share the remaining width. */
    width?: string;
    /**
     * Which columns give way first as the card narrows: 1 always shows, 2 hides
     * below ~820px of table width, 3 below ~1040px (so at a 1024px window only
     * priority 1-2 show), 4 below ~1160px (shown from about a 1366px window). Users can still turn any back on.
     */
    priority?: 1 | 2 | 3 | 4;
    /** Plain-text name for the view menu, mobile cards and CSV export. */
    label?: string;
    /** Text for CSV export; defaults to the raw value. */
    exportValue?: (row: TData) => string | number | null;
  }
}

/**
 * Every list table registers the same features: sorting, client pagination, row
 * selection and column visibility. Search and segment filters run before the table
 * (they also drive the segment counts), so filtering is not registered here.
 */
export const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, text: sortFn_text, datetime: sortFn_datetime, basic: sortFn_basic },
  rowPaginationFeature,
  paginatedRowModel: createPaginatedRowModel(),
  rowSelectionFeature,
  columnVisibilityFeature,
});
export type Features = typeof features;
export const columnHelper = <T extends RowData>() => createColumnHelper<Features, T>();
