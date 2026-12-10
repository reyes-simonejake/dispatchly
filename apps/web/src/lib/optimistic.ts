import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";

/**
 * Optimistic edit of every cached list under `key` (all cities, all ranges).
 * Returns a rollback that puts the exact previous data back, for onError.
 * Server data stays in TanStack Query: this only edits its cache ahead of the reply.
 */
export async function patchLists<T>(queryClient: QueryClient, key: QueryKey, update: (rows: T[]) => T[]): Promise<() => void> {
  await queryClient.cancelQueries({ queryKey: key });
  const snapshot = queryClient.getQueriesData<unknown>({ queryKey: key });
  // Plain lists and paged `{ items, total }` lists are both patched; anything else (a single record) is left alone.
  queryClient.setQueriesData<unknown>({ queryKey: key }, (old: unknown) => {
    if (Array.isArray(old)) return update(old as T[]);
    const items = (old as { items?: unknown } | undefined)?.items;
    return Array.isArray(items) ? { ...(old as object), items: update(items as T[]) } : old;
  });
  return () => {
    for (const [k, data] of snapshot) queryClient.setQueryData(k, data);
  };
}

/** Replace one row by id in a list. */
export const replaceById =
  <T extends { id: string }>(id: string, patch: Partial<T>) =>
  (rows: T[]) =>
    rows.map((r) => (r.id === id ? { ...r, ...patch } : r));

/** Invalidate several entities for one persona after a change settles. */
export function invalidate(queryClient: QueryClient, personaId: string, ...entities: string[]) {
  return Promise.all(entities.map((e) => queryClient.invalidateQueries({ queryKey: [personaId, e] })));
}

/**
 * The one way we confirm a change that can be taken back: a toast with an Undo
 * button that stays 6 s. Sonner's toasts are reachable with Alt+T from the keyboard.
 */
export function undoToast(message: string, onUndo: () => void, description?: string) {
  toast.success(message, { description, duration: 6000, action: { label: "Undo", onClick: onUndo } });
}
