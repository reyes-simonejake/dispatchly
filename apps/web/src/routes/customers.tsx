import { useQuery } from "@tanstack/react-query";
import { UsersRound } from "lucide-react";
import { queries } from "@/api/queries";
import type { Customer } from "@/api/types";
import { DataTable } from "@/components/data-table";
import { columnHelper } from "@/components/data-table-columns";
import { CityName } from "@/components/ref-names";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { formatDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import { RouteGate, ScreenHeader } from "./route-gate";

const h = columnHelper<Customer>();
const columns = [
  h.accessor("name", {
    header: "Customer",
    cell: (c) => (
      <span className="block max-w-52 truncate font-medium" title={c.getValue()}>
        {c.getValue()}
      </span>
    ),
  }),
  h.accessor("phone", { header: "Phone", cell: (c) => <span className="whitespace-nowrap">{c.getValue()}</span> }),
  h.accessor("email", { header: "Email", cell: (c) => c.getValue() ?? <span className="text-muted-foreground">None</span> }),
  h.accessor("cityId", { header: "City", cell: (c) => <CityName id={c.getValue()} /> }),
  h.accessor("jobsCount", { header: "Jobs", meta: { numeric: true } }),
  h.accessor("createdAt", { header: "Customer since", cell: (c) => formatDate(c.getValue()) }),
];

function CustomersScreen() {
  const { persona } = useSession();
  const query = useQuery(queries.customers(persona.id));
  return (
    <>
      <ScreenHeader routeId="customers" />
      <QueryView
        query={query}
        what="customers"
        isEmpty={(d) => d.length === 0}
        empty={
          <EmptyState
            icon={UsersRound}
            title="No customers yet"
            description="A customer record is created the first time a lead books. Repeat enquiries from the same phone or email join the same record."
            action={<LinkButton to="/leads">Open the lead inbox</LinkButton>}
          />
        }
      >
        {(rows) => <DataTable caption="Customers" columns={columns} data={rows} getRowId={(r) => r.id} />}
      </QueryView>
    </>
  );
}

export default function CustomersRoute() {
  return (
    <RouteGate routeId="customers">
      <CustomersScreen />
    </RouteGate>
  );
}
