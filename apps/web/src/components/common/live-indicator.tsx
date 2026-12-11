import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { useSyncExternalStore } from "react";
import { ApiError, isForbidden } from "@/api/client";
import { useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

interface Feed {
  /** Latest successful fetch across the current persona's queries (0 = none yet). */
  updated: number;
  /** Latest failed fetch that says the server could not be reached or broke (0 = none). */
  failed: number;
  /** How many queries exist at all; a screen with no data to watch has nothing to be live about. */
  count: number;
}

const isOutage = (error: unknown) => error instanceof ApiError && (error.status === 0 || error.status >= 500);

/** One cached summary of the current persona's queries. A string snapshot keeps useSyncExternalStore from re-rendering on equal values. */
function useFeed(): Feed {
  const client = useQueryClient();
  const { persona } = useSession();
  const cache = client.getQueryCache();
  const raw = useSyncExternalStore(
    // Deferred: a screen creating its query while rendering must not make this pill update mid-render.
    (cb) => cache.subscribe(() => queueMicrotask(cb)),
    () => {
      const queries = cache.findAll({ queryKey: [persona.id] });
      const updated = queries.reduce((max, q) => Math.max(max, q.state.dataUpdatedAt), 0);
      const failed = queries.reduce((max, q) => (q.state.status === "error" && isOutage(q.state.error) ? Math.max(max, q.state.errorUpdatedAt) : max), 0);
      // A screen this person may not open has nothing to keep up to date.
      const watched = queries.filter((q) => !(q.state.status === "error" && isForbidden(q.state.error))).length;
      return `${updated}|${failed}|${watched}`;
    },
  );
  const [updated = 0, failed = 0, count = 0] = raw.split("|").map(Number);
  return { updated, failed, count };
}

const agoText = (minutes: number) => (minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`);

/**
 * "Live · Updated just now". The dot pulses while data is current and holds still (grey) when the
 * mock scenario is not live. When the server cannot be reached the dot goes hollow and the pill says
 * so, with when data last arrived and a way to try again. Deliberately not a live region while
 * healthy (it changes every refetch); the offline state is announced once.
 */
export function LiveIndicator({ className }: { className?: string }) {
  const { scenario } = useSession();
  const client = useQueryClient();
  const now = useNow();
  const fetching = useIsFetching() > 0;
  const { updated, failed, count } = useFeed();
  const live = scenario === "live" || scenario === "slow";
  // Failed after the last good fetch, or never had one: what is on screen is not current.
  const offline = live && failed > 0 && failed >= updated;
  if (count === 0) return null;
  const ago = updated ? Math.max(0, Math.round((now - updated) / 60_000)) : null;
  const text = offline
    ? ago === null
      ? "Can’t reach the server"
      : `Last updated ${agoText(ago)}`
    : !live
      ? "Paused"
      : fetching
        ? "Updating…"
        : ago === null
          ? "Connecting…"
          : ago < 1
            ? "Updated just now"
            : `Updated ${ago} min ago`;
  return (
    <span
      role={offline ? "status" : undefined}
      className={cn("inline-flex h-11 shrink-0 items-center gap-2 rounded-full glass px-4 text-xs whitespace-nowrap text-muted-foreground", className)}
    >
      <span aria-hidden className="relative grid size-2 place-items-center">
        {live && !offline ? <span className="absolute inset-0 animate-ping rounded-full bg-primary opacity-60 motion-reduce:hidden" /> : null}
        <span className={cn("relative size-2 rounded-full", offline ? "ring-2 ring-foreground ring-inset" : live ? "dot-accent" : "bg-muted-foreground/50")} />
      </span>
      <span className="font-medium text-foreground">{offline ? "Offline" : "Live"}</span>
      <span className="nums">{text}</span>
      {offline ? (
        <button
          type="button"
          onClick={() => void client.refetchQueries({ type: "active" })}
          disabled={fetching}
          className="-mr-2 ml-1 inline-flex h-8 items-center gap-1.5 rounded-full px-3 font-medium text-foreground outline-none hover:bg-foreground/8 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
        >
          <RotateCw aria-hidden className={cn("size-3.5", fetching && "animate-spin motion-reduce:animate-none")} />
          Try again
        </button>
      ) : null}
    </span>
  );
}
