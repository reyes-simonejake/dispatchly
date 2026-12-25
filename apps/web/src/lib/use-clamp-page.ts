import { useEffect } from "react";

/**
 * A page number past the end (typed in the address, or the last row of the last page just left the tab) steps back to
 * the last page that exists. Returns true while that is happening, so the screen does not draw the empty page.
 * `total` must belong to `page`: pass undefined while older data is still on screen.
 */
export function useClampPage(page: number, total: number | undefined, pageSize: number, go: (page: number) => void): boolean {
  const last = total === undefined ? page : Math.max(1, Math.ceil(total / pageSize));
  const past = page > last;
  useEffect(() => {
    if (past) go(last);
  }, [past, last, go]);
  return past;
}
