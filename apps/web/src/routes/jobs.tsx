import { useQuery } from "@tanstack/react-query";
import { ClipboardList } from "lucide-react";
import { queries } from "@/api/queries";
import type { Job } from "@/api/types";
import { DataTable } from "@/components/data-table";
import { columnHelper } from "@/components/data-table-columns";
import { PersonName, ServiceName } from "@/components/ref-names";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { JobStatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney, formatTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { RouteGate, ScreenHeader } from "./route-gate";

const h = columnHelper<Job>();
const base = [
  h.accessor("reference", { header: "Job", cell: (c) => <span className="font-medium tabular-nums">{c.getValue()}</span> }),
  h.accessor("customerName", {
    header: "Customer",
    cell: (c) => (
      <div className="grid">
        <span>{c.getValue()}</span>
        <span className="text-xs text-muted-foreground">{c.row.original.address}</span>
      </div>
    ),
  }),
  h.accessor("serviceId", { header: "Service", cell: (c) => <ServiceName id={c.getValue()} /> }),
  h.accessor("startsAt", {
    header: "When",
    cell: (c) => (
      <span className="whitespace-nowrap tabular-nums">
        {formatDate(c.getValue())}, {formatTime(c.getValue())}
      </span>
    ),
  }),
  h.accessor("assigneeId", { header: "Crew", cell: (c) => <PersonName id={c.getValue()} /> }),
  h.accessor("status", { header: "Status", cell: (c) => <JobStatusBadge status={c.getValue()} /> }),
];
const managerColumns = [
  ...base,
  h.accessor("priceMinor", {
    header: "Price",
    meta: { numeric: true },
    cell: (c) => {
      const v = c.getValue();
      return v === undefined ? "" : formatMoney(v);
    },
  }),
];
// Crew roles: no price column (the API also omits it for subcontractors).
const crewColumns = base.filter((col) => col.header !== "Crew");

function JobsScreen() {
  const { persona } = useSession();
  const query = useQuery(queries.jobs(persona.id));
  const isCrew = persona.role === "STAFF" || persona.role === "SUBCONTRACTOR";
  return (
    <>
      <ScreenHeader routeId="jobs" />
      <QueryView
        query={query}
        what="jobs"
        isEmpty={(d) => d.length === 0}
        empty={
          <EmptyState
            icon={ClipboardList}
            title={isCrew ? "No jobs assigned to you" : "No jobs yet"}
            description={
              isCrew
                ? "When a manager books you onto a job, it shows up here and on your Today screen."
                : "Jobs are created when a quote is accepted and booked. The board view arrives in Phase 3."
            }
            action={isCrew ? <LinkButton to="/today">Go to today</LinkButton> : <LinkButton to="/leads">Open the lead inbox</LinkButton>}
          />
        }
      >
        {(rows) => (
          <DataTable caption="Jobs" columns={isCrew ? crewColumns : managerColumns} data={rows} getRowId={(r) => r.id} />
        )}
      </QueryView>
    </>
  );
}

export default function JobsRoute() {
  return (
    <RouteGate routeId="jobs">
      <JobsScreen />
    </RouteGate>
  );
}
