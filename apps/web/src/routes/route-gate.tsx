import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { PermissionDenied } from "@/components/states/states";
import { canAccess, labelFor, navItem, type RouteId } from "@/lib/nav";
import { useSession } from "@/lib/session";

/**
 * Shows the permission-denied state when a role opens a screen it cannot use
 * (for example from a shared link). UX only: the API enforces access.
 */
export function RouteGate({ routeId, children }: { routeId: RouteId; children: ReactNode }) {
  const { persona } = useSession();
  if (canAccess(persona.role, routeId)) return children;
  const item = navItem(routeId);
  return (
    <>
      <PageHeader title={labelFor(item, "ADMIN")} />
      <PermissionDenied what={labelFor(item, "ADMIN").toLowerCase()} />
    </>
  );
}

/** Header for a gated screen, using the role-specific label and description. */
export function ScreenHeader({ routeId, actions }: { routeId: RouteId; actions?: ReactNode }) {
  const { persona } = useSession();
  const item = navItem(routeId);
  return <PageHeader title={labelFor(item, persona.role)} description={item.description} actions={actions} />;
}
