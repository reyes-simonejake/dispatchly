import { useQuery } from "@tanstack/react-query";
import { queries } from "@/api/queries";
import { useLookups } from "./lookups";
import { buildNeedsYou } from "./needs-you";
import { useScope } from "./session";
import { useNow } from "./use-now";

/** The to-do list's data, shared by the card header (count) and the list itself. */
export function useNeedsYou() {
  const scope = useScope();
  const now = useNow();
  const lk = useLookups();
  const leads = useQuery(queries.leads(scope));
  const invoices = useQuery(queries.invoices(scope));
  const items = leads.data && invoices.data && lk.ready ? buildNeedsYou(leads.data.items, invoices.data.items, now, lk) : null;
  return { leads, invoices, items };
}
