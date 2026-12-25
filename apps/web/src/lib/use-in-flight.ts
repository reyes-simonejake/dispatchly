import { type MutationFilters, useIsMutating, useQueryClient } from "@tanstack/react-query";

/**
 * Whether a matching request is on its way. `now` is for drawing; `check()` is for event handlers: a dialog asked to
 * close in the instant after sending must not act on what it last drew.
 */
export function useInFlight(filters: MutationFilters) {
  const queryClient = useQueryClient();
  const now = useIsMutating(filters) > 0;
  return { now, check: () => queryClient.isMutating(filters) > 0 };
}
