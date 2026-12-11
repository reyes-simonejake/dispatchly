import type { UseQueryResult } from "@tanstack/react-query";
import { AlertTriangle, Lock, type LucideIcon, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { ApiError, isForbidden, isSessionEnded } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { homePath, ROLE_LABEL } from "@/lib/nav";
import { useSession } from "@/lib/session";

export function LoadingState({ rows = 6, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-2">
      <span className="sr-only">{label}…</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-12 w-full rounded-2xl bg-card" style={{ opacity: 1 - i * 0.12 }} />
      ))}
    </div>
  );
}

/** Skeleton in the shape of a DataTable card: toolbar, header band, rows, footer. */
export function TableSkeleton({ label = "Loading", rows = 8 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="surface-card flex flex-col gap-4 p-4 sm:p-5">
      <span className="sr-only">{label}…</span>
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-10 w-80 rounded-full" />
        <div className="hidden gap-2 sm:flex">
          <Skeleton className="h-9 w-64 rounded-lg" />
          <Skeleton className="h-9 w-44 rounded-lg" />
        </div>
      </div>
      <Skeleton className="h-10 w-full rounded-lg" />
      <div className="flex flex-col">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex h-13 items-center gap-4 border-b border-border px-4">
            <Skeleton className="size-4 rounded" />
            <Skeleton className="size-7 rounded-full" />
            <Skeleton className="h-3.5 rounded-full" style={{ width: `${18 + ((i * 7) % 12)}%` }} />
            <Skeleton className="ml-auto h-3.5 w-24 rounded-full" />
            <Skeleton className="h-3.5 w-16 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  /** One line on why it is empty. */
  description: string;
  /** The one next step. */
  action?: ReactNode;
  /** A quieter second option, e.g. "Learn how replies work". */
  secondary?: ReactNode;
  /**
   * page: its own card, for a whole screen. panel: inside a card that already exists.
   * compact: a column, a popover or a list, where the art would crowd the content.
   */
  size?: "page" | "panel" | "compact";
  className?: string;
}

/**
 * The picture above every empty message: a small paper tile with the screen's icon, two ghost tiles
 * behind it standing in for the rows that will arrive, and one lime dot. Drawn from the same three
 * colours as the rest of the product, so it reads as part of the screen and not as clip art.
 */
function EmptyArt({ icon: Icon, size }: { icon: LucideIcon; size: "page" | "panel" }) {
  const big = size === "page";
  return (
    <div aria-hidden className={cn("relative grid shrink-0 place-items-center", big ? "mb-1 size-24" : "size-20")}>
      <span className={cn("absolute rounded-2xl bg-muted ring-1 ring-border/70 -rotate-[9deg]", big ? "size-14 -translate-x-3.5 translate-y-1.5" : "size-12 -translate-x-3 translate-y-1")} />
      <span className={cn("absolute rounded-2xl bg-muted/80 ring-1 ring-border/50 rotate-[9deg]", big ? "size-14 translate-x-3.5 translate-y-1.5" : "size-12 translate-x-3 translate-y-1")} />
      <span className={cn("relative grid place-items-center rounded-2xl bg-card text-foreground shadow-sm ring-1 ring-border [&_svg]:block", big ? "size-16 [&_svg]:size-7" : "size-14 [&_svg]:size-6")}>
        <Icon strokeWidth={1.5} />
        <span className="dot-accent absolute -top-1 -right-1 size-3.5 rounded-full ring-2 ring-card" />
      </span>
    </div>
  );
}

/**
 * The one empty state. Icon art, a short headline, one line on why it is empty, one next action.
 * Use it for "nothing here yet", "nothing matches your filters" (action: Clear filters) and "no results".
 */
export function EmptyState({ icon: Icon, title, description, action, secondary, size = "page", className }: EmptyStateProps) {
  const compact = size === "compact";
  return (
    <Empty
      className={cn(
        "animate-in fade-in-0 duration-300 motion-reduce:animate-none",
        size === "page" && "surface-card py-16",
        size === "panel" && "py-8",
        compact && "gap-3 p-4",
        className,
      )}
    >
      <EmptyHeader className={cn("max-w-md", compact && "max-w-xs gap-1")}>
        {compact ? (
          <EmptyMedia variant="icon" className="mb-1 size-10 rounded-full bg-muted [&_svg]:size-4.5">
            <Icon aria-hidden strokeWidth={1.5} />
          </EmptyMedia>
        ) : (
          <EmptyArt icon={Icon} size={size} />
        )}
        <EmptyTitle className={cn("text-lg font-normal tracking-tight text-balance", compact && "text-sm font-medium")}>{title}</EmptyTitle>
        <EmptyDescription className={cn("text-sm/relaxed text-pretty", compact && "text-xs/relaxed")}>{description}</EmptyDescription>
      </EmptyHeader>
      {action || secondary ? (
        <EmptyContent className="flex-row flex-wrap justify-center gap-2">
          {action}
          {secondary}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

/** One slim line above content that is still usable but has nothing in it, e.g. an empty day on the calendar. */
export function EmptyStrip({ icon: Icon, title, description, action }: { icon: LucideIcon; title: string; description: string; action?: ReactNode }) {
  return (
    <div role="status" className="surface-card flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-muted [&_svg]:size-4.5">
        <Icon strokeWidth={1.5} />
      </span>
      <p className="min-w-0 flex-1 basis-60 text-sm">
        <span className="font-medium">{title}</span> <span className="text-muted-foreground">{description}</span>
      </p>
      {action}
    </div>
  );
}

/** Same room as the chart it stands in for (so nothing jumps), with a quiet skeleton plot and the message on top. */
export function ChartEmpty({ title, description, action, className }: { title: string; description: string; action?: ReactNode; className?: string }) {
  // Heights are fixed on purpose: a calm rising shape, never read as data.
  const bars = [32, 52, 38, 66, 44, 58, 36, 72];
  return (
    <div className={cn("relative flex min-h-56 w-full flex-1 flex-col overflow-hidden rounded-xl", className)}>
      <div aria-hidden className="absolute inset-0 grid grid-rows-4">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className="border-b border-border/70" />
        ))}
      </div>
      <div aria-hidden className="absolute inset-x-3 top-0 bottom-6 flex items-end gap-[4%]">
        {bars.map((h, i) => (
          <span key={i} className="flex-1 rounded-t-md bg-muted/70" style={{ height: `${h}%` }} />
        ))}
      </div>
      <div className="relative m-auto grid max-w-xs justify-items-center gap-1.5 rounded-2xl bg-card/95 px-6 py-5 text-center shadow-sm ring-1 ring-border">
        <p className="text-sm font-medium text-balance">{title}</p>
        <p className="text-xs/relaxed text-muted-foreground text-pretty">{description}</p>
        {action ? <div className="mt-1.5">{action}</div> : null}
      </div>
    </div>
  );
}

/** What went wrong, in plain words, and what to do: try again. */
export function ErrorState({ error, onRetry, what = "this page" }: { error: unknown; onRetry?: () => void; what?: string }) {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  // A server fault is not the visitor's connection: do not blame it.
  const serverFault = error instanceof ApiError && error.status >= 500;
  const advice = /again\.$/.test(message) ? message : serverFault ? `${message} Try again in a moment.` : `${message} Check your internet connection and try again.`;
  return (
    <Empty role="alert" className="surface-card py-14">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="bg-accent-soft text-foreground">
          <AlertTriangle aria-hidden />
        </EmptyMedia>
        <EmptyTitle>We couldn’t load {what}</EmptyTitle>
        <EmptyDescription>{advice}</EmptyDescription>
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <Button variant="secondary" className="h-10 rounded-full px-4" onClick={onRetry}>
            <RotateCw aria-hidden />
            Try again
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

/** The sign-in no longer counts (it expired, or your role or cities changed). Asks for a fresh sign-in; never retries the old one. */
export function SessionEnded() {
  return (
    <Empty role="alert" className="surface-card py-14">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Lock aria-hidden />
        </EmptyMedia>
        <EmptyTitle>Sign in again to continue</EmptyTitle>
        <EmptyDescription>Your sign-in ended, or something about your account changed. Nothing you saved was lost.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="secondary" className="h-10 rounded-full px-4" onClick={() => window.location.reload()}>
          <RotateCw aria-hidden />
          Reload and sign in
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export function PermissionDenied({ what = "this screen" }: { what?: string }) {
  const { persona, signOut } = useSession();
  const { pathname } = useLocation();
  const home = homePath(persona.role);
  // Never offer a link back to the page that just said no.
  const onHome = pathname === home;
  return (
    <Empty role="alert" className="surface-card py-14">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Lock aria-hidden />
        </EmptyMedia>
        <EmptyTitle>You can’t open {what}</EmptyTitle>
        <EmptyDescription>
          You’re signed in as {persona.name}, {ROLE_LABEL[persona.role].toLowerCase()}. This page is for other roles. If you need it, ask the business owner.
        </EmptyDescription>
      </EmptyHeader>
      {onHome && !signOut ? null : (
        <EmptyContent>
          {onHome ? (
            <Button variant="secondary" className="h-10 rounded-full px-4" onClick={signOut}>
              Sign out
            </Button>
          ) : (
            <Button asChild variant="secondary" className="h-10 rounded-full px-4">
              <Link to={home}>Go to your home screen</Link>
            </Button>
          )}
        </EmptyContent>
      )}
    </Empty>
  );
}

interface QueryViewProps<T> {
  query: UseQueryResult<T>;
  isEmpty?: (data: T) => boolean;
  empty: ReactNode;
  loading?: ReactNode;
  /** Names the data for the permission-denied message, e.g. "leads". */
  what?: string;
  /** Wraps the error and permission states, e.g. to keep the page header above them. */
  wrap?: (node: ReactNode) => ReactNode;
  children: (data: T) => ReactNode;
}

/** One place that maps a query to loading, error, permission-denied, empty or data. */
export function QueryView<T>({ query, isEmpty, empty, loading, what, wrap = (n) => n, children }: QueryViewProps<T>) {
  if (query.isPending) return loading ?? <LoadingState />;
  if (query.isError) {
    if (isSessionEnded(query.error)) return wrap(<SessionEnded />);
    if (isForbidden(query.error)) return wrap(<PermissionDenied what={what} />);
    return wrap(<ErrorState error={query.error} what={what} onRetry={() => void query.refetch()} />);
  }
  if (isEmpty?.(query.data)) return empty;
  return children(query.data);
}
