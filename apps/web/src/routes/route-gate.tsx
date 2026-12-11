import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { Link } from "react-router";
import { EmptyState, PermissionDenied } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { canAccess, homePath, isConnected, labelFor, navItem, type RouteId } from "@/lib/nav";
import { useSession } from "@/lib/session";

/**
 * Shows the permission-denied state when a role opens a screen it cannot use
 * (for example from a shared link). UX only: the API enforces access.
 */
export function RouteGate({ routeId, children }: { routeId: RouteId; children: ReactNode }) {
  const { persona } = useSession();
  const item = navItem(routeId);
  if (!isConnected(routeId)) {
    return (
      <>
        <PageHeader title={labelFor(item, "ADMIN")} />
        <EmptyState
          icon={item.icon}
          title="Not connected yet"
          description="This screen works in the demo. With your live account, only inquiries and customers are connected so far."
          action={
            <Button asChild>
              <Link to={homePath(persona.role)}>Go to your home screen</Link>
            </Button>
          }
        />
      </>
    );
  }
  if (canAccess(persona.role, routeId)) return children;
  return (
    <>
      <PageHeader title={labelFor(item, "ADMIN")} />
      <PermissionDenied what={`the ${labelFor(item, "ADMIN")} page`} />
    </>
  );
}

/** Header for a gated screen, using the role-specific label and description. */
export function ScreenHeader({ routeId, actions }: { routeId: RouteId; actions?: ReactNode }) {
  const { persona } = useSession();
  const item = navItem(routeId);
  return <PageHeader title={labelFor(item, persona.role)} description={item.description} actions={actions} />;
}
