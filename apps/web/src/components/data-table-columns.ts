import { type CellData, createColumnHelper, type RowData, type TableFeatures, tableFeatures } from "@tanstack/react-table";

declare module "@tanstack/react-table" {
  // Declaration merging must repeat the library's exact signature.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<in out TFeatures extends TableFeatures, in out TData extends RowData, TValue extends CellData = CellData> {
    /** Right-align numbers and money so digits line up. */
    numeric?: boolean;
  }
}

/** Core features only for Phase 1; add sorting/pagination features when lists need them. */
export const features = tableFeatures({});
export type Features = typeof features;
export const columnHelper = <T extends RowData>() => createColumnHelper<Features, T>();
