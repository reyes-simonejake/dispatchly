import { useQuery } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import { queries } from "@/api/queries";
import type { Lead } from "@/api/types";
import { DataTable } from "@/components/data-table";
import { RelativeTime } from "@/components/relative-time";
import { columnHelper } from "@/components/data-table-columns";
import { CityName, PersonName, ServiceName } from "@/components/ref-names";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { LeadStatusBadge, SlaBadge } from "@/components/status-badge";
import { useSession } from "@/lib/session";
import { RouteGate, ScreenHeader } from "./route-gate";

const CHANNEL: Record<Lead["source"]["channel"], string> = {
  GOOGLE_ADS: "Google Ads",
  META_ADS: "Meta Ads",
  ORGANIC: "Website",
  REFERRAL: "Referral",
  DIRECT: "Direct",
};

const h = columnHelper<Lead>();
const columns = [
  h.accessor("customerName", {
    header: "Lead",
    cell: (c) => (
      <div className="grid">
        <span className="max-w-52 truncate font-medium" title={c.getValue()}>
          {c.getValue()}
        </span>
        <RelativeTime iso={c.row.original.createdAt} className="text-xs text-muted-foreground" />
      </div>
    ),
  }),
  h.accessor("serviceId", { header: "Service", cell: (c) => <ServiceName id={c.getValue()} /> }),
  h.accessor("cityId", { header: "City", cell: (c) => <CityName id={c.getValue()} /> }),
  h.accessor("source", {
    header: "Source",
    cell: (c) => (
      <div className="grid">
        <span>{CHANNEL[c.getValue().channel]}</span>
        {c.getValue().campaign ? <span className="text-xs text-muted-foreground">{c.getValue().campaign}</span> : null}
      </div>
    ),
  }),
  h.accessor("assigneeId", { header: "Owner", cell: (c) => <PersonName id={c.getValue()} /> }),
  h.accessor("status", { header: "Status", cell: (c) => <LeadStatusBadge status={c.getValue()} /> }),
  h.accessor("slaDueAt", {
    header: "First reply",
    cell: (c) =>
      c.row.original.status === "NEW" || c.row.original.status === "ASSIGNED" ? (
        <SlaBadge dueAt={c.getValue()} />
      ) : (
        <span className="text-muted-foreground">Replied</span>
      ),
  }),
];

function LeadsScreen() {
  const { persona } = useSession();
  const query = useQuery(queries.leads(persona.id));
  return (
    <>
      <ScreenHeader routeId="leads" />
      <QueryView
        query={query}
        what="leads"
        isEmpty={(d) => d.length === 0}
        empty={
          <EmptyState
            icon={Inbox}
            title="No leads yet"
            description="New enquiries from the booking form, ads and phone land here, already assigned to someone in the right city."
            action={<LinkButton to="/customers">View customers</LinkButton>}
          />
        }
      >
        {(leads) => <DataTable caption="Leads" columns={columns} data={leads} getRowId={(l) => l.id} />}
      </QueryView>
    </>
  );
}

export default function LeadsRoute() {
  return (
    <RouteGate routeId="leads">
      <LeadsScreen />
    </RouteGate>
  );
}
