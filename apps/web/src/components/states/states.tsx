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

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ icon: Icon, title, description, action }: EmptyStateProps) {
  return (
    <Empty className="surface-card py-14">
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

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : "Something went wrong loading this screen.";
  return (
    <Empty role="alert" className="surface-card py-14">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="bg-accent-soft text-accent-strong">
          <AlertTriangle aria-hidden />
        </EmptyMedia>
        <EmptyTitle>This screen could not load</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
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
        <EmptyTitle>You don’t have access to {what}</EmptyTitle>
        <EmptyDescription>
          You’re signed in as {persona.name} ({ROLE_LABEL[persona.role]}). Ask an admin if you need access, or switch role
          from the menu at the bottom of the sidebar.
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
  children: (data: T) => ReactNode;
}

/** One place that maps a query to loading, error, permission-denied, empty or data. */
export function QueryView<T>({ query, isEmpty, empty, loading, what, children }: QueryViewProps<T>) {
  if (query.isPending) return loading ?? <LoadingState />;
  if (query.isError) {
    if (isForbidden(query.error)) return <PermissionDenied what={what} />;
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (isEmpty?.(query.data)) return empty;
  return children(query.data);
}
