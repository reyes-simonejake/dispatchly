import { useQuery } from "@tanstack/react-query";
import { ReceiptText } from "lucide-react";
import { queries } from "@/api/queries";
import type { Invoice } from "@/api/types";
import { DataTable } from "@/components/data-table";
import { columnHelper } from "@/components/data-table-columns";
import { CityName } from "@/components/ref-names";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { InvoiceStatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { RouteGate, ScreenHeader } from "./route-gate";

const h = columnHelper<Invoice>();
const columns = [
  h.accessor("number", { header: "Invoice", cell: (c) => <span className="font-medium tabular-nums">{c.getValue()}</span> }),
  h.accessor("customerName", { header: "Customer" }),
  h.accessor("cityId", { header: "City", cell: (c) => <CityName id={c.getValue()} /> }),
  h.accessor("status", { header: "Status", cell: (c) => <InvoiceStatusBadge status={c.getValue()} /> }),
  h.accessor("dueAt", { header: "Due", cell: (c) => formatDate(c.getValue()) }),
  h.accessor("totalMinor", { header: "Total", meta: { numeric: true }, cell: (c) => formatMoney(c.getValue()) }),
];

function InvoicesScreen() {
  const { persona } = useSession();
  const query = useQuery(queries.invoices(persona.id));
  const isSub = persona.role === "SUBCONTRACTOR";
  return (
    <>
      <ScreenHeader routeId="invoices" />
      <QueryView
        query={query}
        what="invoices"
        isEmpty={(d) => d.length === 0}
        empty={
          <EmptyState
            icon={ReceiptText}
            title="No invoices yet"
            description={
              isSub
                ? "When you complete a job, a self-billing invoice for it appears here with its payout date."
                : "Invoices are created from completed jobs. Once sent, you can follow them through to paid here."
            }
            action={<LinkButton to="/jobs">{isSub ? "See my jobs" : "See completed jobs"}</LinkButton>}
          />
        }
      >
        {(rows) => <DataTable caption="Invoices" columns={columns} data={rows} getRowId={(r) => r.id} />}
      </QueryView>
    </>
  );
}

export default function InvoicesRoute() {
  return (
    <RouteGate routeId="invoices">
      <InvoicesScreen />
    </RouteGate>
  );
}
