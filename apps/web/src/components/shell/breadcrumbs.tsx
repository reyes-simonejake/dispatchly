import { useQuery } from "@tanstack/react-query";
import { Link, useMatches } from "react-router";
import { queries } from "@/api/queries";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { homePath, labelFor, navItem, type RouteId } from "@/lib/nav";
import { useSession } from "@/lib/session";

export interface RouteHandle {
  routeId: RouteId;
}

const isRouteHandle = (handle: unknown): handle is RouteHandle =>
  typeof handle === "object" && handle !== null && "routeId" in handle;

/** City scope, then the current screen. Deeper levels arrive with detail pages. */
export function Breadcrumbs() {
  const { persona } = useSession();
  const reference = useQuery(queries.reference(persona.id));
  const match = useMatches().findLast((m) => isRouteHandle(m.handle));
  const routeId = match && isRouteHandle(match.handle) ? match.handle.routeId : null;

  const scope =
    persona.cityId === null ? "All cities" : (reference.data?.cities.find((c) => c.id === persona.cityId)?.name ?? "Your city");

  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem className="hidden sm:inline-flex">
          <BreadcrumbLink asChild>
            <Link to={homePath(persona.role)}>{scope}</Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        {routeId ? (
          <>
            <BreadcrumbSeparator className="hidden sm:block" />
            <BreadcrumbItem>
              <BreadcrumbPage>{labelFor(navItem(routeId), persona.role)}</BreadcrumbPage>
            </BreadcrumbItem>
          </>
        ) : null}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
