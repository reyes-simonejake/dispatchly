import { useSearchParams } from "react-router";
import { paginate } from "./paginate";

/**
 * Pages a list with the page number in the URL (`?<key>=2`), so opening an item and
 * coming back lands on the same page.
 */
export function useUrlPage<T>(items: T[], key: string, size: number) {
  const [params, setParams] = useSearchParams();
  const page = paginate(items, Number(params.get(key) ?? 1) - 1, size);
  const setPage = (index: number) =>
    setParams((p) => (index > 0 ? p.set(key, String(index + 1)) : p.delete(key), p), { replace: true, preventScrollReset: true });
  return { ...page, setPage };
}
