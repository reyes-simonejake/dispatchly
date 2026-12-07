import type { UseQueryResult } from "@tanstack/react-query";
import { AlertTriangle, Lock, type LucideIcon, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { isForbidden } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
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
  description: string;
  action?: ReactNode;
}

export function EmptyState({ icon: Icon, title, description, action }: EmptyStateProps) {
  return (
    <Empty className="surface-card py-14 animate-in fade-in-0 zoom-in-[0.98] duration-300 motion-reduce:animate-none">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

/** What went wrong, in plain words, and what to do: try again. */
export function ErrorState({ error, onRetry, what = "this page" }: { error: unknown; onRetry?: () => void; what?: string }) {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  const advice = /again\.$/.test(message) ? message : `${message} Check your internet connection and try again.`;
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

export function PermissionDenied({ what = "this screen" }: { what?: string }) {
  const { persona } = useSession();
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
      <EmptyContent>
        <Button asChild variant="secondary" className="h-10 rounded-full px-4">
          <Link to={homePath(persona.role)}>Go to your home screen</Link>
        </Button>
      </EmptyContent>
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
    if (isForbidden(query.error)) return wrap(<PermissionDenied what={what} />);
    return wrap(<ErrorState error={query.error} what={what} onRetry={() => void query.refetch()} />);
  }
  if (isEmpty?.(query.data)) return empty;
  return children(query.data);
}
