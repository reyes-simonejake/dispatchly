import { MAX_PAGE } from "@dispatchly/shared";
import type { PaginationState, SortingState, Updater } from "@tanstack/react-table";
import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";

export const PAGE_SIZES = [10, 20, 50] as const;

interface Options {
  defaultSort: { id: string; desc: boolean };
  defaultSegment?: string;
}

const resolve = <T,>(updater: Updater<T>, old: T): T => (typeof updater === "function" ? (updater as (o: T) => T)(old) : updater);

/**
 * Table state lives in the URL so a link (or reload, or Back) opens the same view:
 *   ?q=search&seg=overdue&owner=usr-dana&sort=createdAt.desc&page=2&size=20&open=lead-4
 * Defaults are omitted from the URL. Changing search, segment or a filter resets the page.
 */
export function useTableUrlState({ defaultSort, defaultSegment = "all" }: Options) {
  const [params, setParams] = useSearchParams();

  const update = useCallback(
    (patch: Record<string, string | null>, resetPage = true) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === "") next.delete(k);
            else next.set(k, v);
          }
          if (resetPage) next.delete("page");
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const sortParam = params.get("sort");
  const sorting = useMemo<SortingState>(() => {
    if (!sortParam) return [defaultSort];
    const [id, dir] = sortParam.split(".");
    return id ? [{ id, desc: dir === "desc" }] : [defaultSort];
  }, [sortParam, defaultSort]);

  const sizeParam = Number(params.get("size"));
  const pageSize = (PAGE_SIZES as readonly number[]).includes(sizeParam) ? sizeParam : 10;
  // The API caps page at MAX_PAGE, so the pager never asks for more.
  const pageIndex = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1)) - 1;
  const pagination = useMemo<PaginationState>(() => ({ pageIndex, pageSize }), [pageIndex, pageSize]);

  const onSortingChange = useCallback(
    (updater: Updater<SortingState>) => {
      const next = resolve(updater, sorting)[0];
      const isDefault = next && next.id === defaultSort.id && next.desc === defaultSort.desc;
      update({ sort: next && !isDefault ? `${next.id}.${next.desc ? "desc" : "asc"}` : null });
    },
    [sorting, defaultSort, update],
  );

  const onPaginationChange = useCallback(
    (updater: Updater<PaginationState>) => {
      const next = resolve(updater, pagination);
      update({ page: next.pageIndex > 0 ? String(next.pageIndex + 1) : null, size: next.pageSize !== 10 ? String(next.pageSize) : null }, false);
    },
    [pagination, update],
  );

  // Stable setters, so memoised columns that call them do not rebuild every render.
  const setQ = useCallback((q: string) => update({ q }), [update]);
  const setSegment = useCallback((seg: string) => update({ seg: seg === defaultSegment ? null : seg }), [update, defaultSegment]);
  const setFilter = useCallback((key: string, value: string | null) => update({ [key]: value }), [update]);
  const setOpen = useCallback((id: string | null) => update({ open: id }, false), [update]);
  const clearFilters = useCallback(() => update({ q: null, seg: null, owner: null, crew: null, kind: null, status: null, city: null, order: null, from: null, to: null }), [update]);

  return {
    q: params.get("q") ?? "",
    setQ,
    segment: params.get("seg") ?? defaultSegment,
    setSegment,
    filter: (key: string) => params.get(key),
    setFilter,
    open: params.get("open"),
    setOpen,
    clearFilters,
    sorting,
    onSortingChange,
    pagination,
    onPaginationChange,
  };
}

/** Case- and accent-insensitive "contains" across a few fields. */
export function matches(query: string, ...fields: Array<string | null | undefined>): boolean {
  const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const q = norm(query.trim());
  if (!q) return true;
  return fields.some((f) => f && norm(f).includes(q));
}
