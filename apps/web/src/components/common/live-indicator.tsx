import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/** Latest successful fetch across the current persona's queries. */
function useLastUpdated(): number {
  const client = useQueryClient();
  const { persona } = useSession();
  const cache = client.getQueryCache();
  return useSyncExternalStore(
    (cb) => cache.subscribe(cb),
    () => cache.findAll({ queryKey: [persona.id] }).reduce((max, q) => Math.max(max, q.state.dataUpdatedAt), 0),
  );
}

/**
 * "Live · Updated just now". The dot pulses while data is current and holds still
 * (grey) when the mock scenario is not live. Deliberately not a live region: it
 * changes every refetch, and announcing that would drown out real content.
 */
export function LiveIndicator({ className }: { className?: string }) {
  const { scenario } = useSession();
  const now = useNow();
  const fetching = useIsFetching() > 0;
  const updated = useLastUpdated();
  const live = scenario === "live" || scenario === "slow";
  const ago = updated ? Math.max(0, Math.round((now - updated) / 60_000)) : null;
  const text = !live ? "Paused" : fetching ? "Updating…" : ago === null ? "Connecting…" : ago < 1 ? "Updated just now" : `Updated ${ago} min ago`;
  return (
    <span className={cn("inline-flex h-11 shrink-0 items-center gap-2 rounded-full glass px-4 text-xs whitespace-nowrap text-muted-foreground", className)}>
      <span aria-hidden className="relative grid size-2 place-items-center">
        {live ? <span className="absolute inset-0 animate-ping rounded-full bg-primary opacity-60 motion-reduce:hidden" /> : null}
        <span className={cn("relative size-2 rounded-full", live ? "dot-accent" : "bg-muted-foreground/50")} />
      </span>
      <span className="font-medium text-foreground">Live</span>
      <span className="nums">{text}</span>
    </span>
  );
}
