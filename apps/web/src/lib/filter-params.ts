/**
 * The address's query with one change of filter made: it starts again at the first page. `null` removes a key; an empty
 * string is kept, so a date box being retyped does not jump back to the default range. `unlessSet` fills keys the
 * address does not have yet.
 */
export function patchFilters(search: string, patch: Record<string, string | null>, unlessSet: Record<string, string> = {}): URLSearchParams {
  const params = new URLSearchParams(search);
  params.delete("page");
  for (const [k, v] of Object.entries(unlessSet)) if (!params.has(k)) params.set(k, v);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) params.delete(k);
    else params.set(k, v);
  }
  return params;
}
