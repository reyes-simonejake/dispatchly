import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { queries } from "@/api/queries";
import type { StaffKind, StaffMember } from "@/api/types";
import { DataTable } from "@/components/data-table";
import { columnHelper } from "@/components/data-table-columns";
import { CityName, ServiceName } from "@/components/ref-names";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { useSession } from "@/lib/session";
import { RouteGate, ScreenHeader } from "./route-gate";

const KIND: Record<StaffKind, string> = { STAFF: "Employee", SUBCONTRACTOR: "Subcontractor", CITY_MANAGER: "City manager" };

const h = columnHelper<StaffMember>();
const columns = [
  h.accessor("name", { header: "Name", cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
  h.accessor("kind", { header: "Type", cell: (c) => KIND[c.getValue()] }),
  h.accessor("cityId", { header: "City", cell: (c) => <CityName id={c.getValue()} /> }),
  h.accessor("serviceIds", {
    header: "Covers",
    cell: (c) =>
      c.getValue().length === 0 ? (
        <span className="text-muted-foreground">Management</span>
      ) : (
        <span className="text-sm">
          {c.getValue().map((id, i) => (
            <span key={id}>
              {i > 0 ? ", " : null}
              <ServiceName id={id} />
            </span>
          ))}
        </span>
      ),
  }),
  h.accessor("active", {
    header: "Status",
    cell: (c) => (c.getValue() ? "Active" : <span className="text-muted-foreground">Inactive</span>),
  }),
];

function StaffScreen() {
  const { persona } = useSession();
  const query = useQuery(queries.staff(persona.id));
  return (
    <>
      <ScreenHeader routeId="staff" />
      <QueryView
        query={query}
        what="staff"
        isEmpty={(d) => d.length === 0}
        empty={
          <EmptyState
            icon={Users}
            title="No team members yet"
            description="Add cleaners, crews and subcontractors with the cities and services they cover, so leads and jobs can be routed to them."
            action={<LinkButton to="/settings">Check company settings</LinkButton>}
          />
        }
      >
        {(rows) => <DataTable caption="Staff and subcontractors" columns={columns} data={rows} getRowId={(r) => r.id} />}
      </QueryView>
    </>
  );
}

export default function StaffRoute() {
  return (
    <RouteGate routeId="staff">
      <StaffScreen />
    </RouteGate>
  );
}
