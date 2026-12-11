export interface Page<T> {
  rows: T[];
  /** Zero-based, clamped to what exists now. */
  pageIndex: number;
  pageCount: number;
  from: number;
  to: number;
  total: number;
  /** Copies from the first page, drawn invisibly on a short last page so the height holds. */
  filler: T[];
}

/** One page of a list. A page past the end (data shrank, old link) clamps to the last one. */
export function paginate<T>(items: T[], requested: number, size: number): Page<T> {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const pageIndex = Math.min(Math.max(0, Math.trunc(requested) || 0), pageCount - 1);
  const start = pageIndex * size;
  const rows = items.slice(start, start + size);
  return { rows, pageIndex, pageCount, from: total ? start + 1 : 0, to: start + rows.length, total, filler: pageCount > 1 ? items.slice(0, size - rows.length) : [] };
}
