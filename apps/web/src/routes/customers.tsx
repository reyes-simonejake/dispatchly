import type { Customer } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookUser, Download, Mail, Phone, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import type { z } from "zod";
import { crm } from "@/api/crm";
import { queries } from "@/api/queries";
import { AddCustomerForm } from "@/api/schemas";
import { SecondaryActions } from "@/components/header-actions";
import { PersonAvatar } from "@/components/common/person-avatar";
import { bulkButtonClass, DateCell, Missing, MoneyCell, NumberCell, RowActions, TextCell, Truncate } from "@/components/data-table/cells";
import { CardButton } from "@/components/data-table/card-button";
import { DataTable } from "@/components/data-table/data-table";
import { columnHelper } from "@/components/data-table/features";
import { SearchInput, SegmentTabs } from "@/components/data-table/toolbar";
import { matches, useTableUrlState } from "@/components/data-table/url-state";
import { CustomerProfile } from "@/components/customers/customer-profile";
import { SelectField } from "@/components/forms/fields";
import { FormSheet } from "@/components/forms/form-sheet";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView, TableSkeleton } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { downloadCsv } from "@/lib/csv";
import { possibleDuplicates } from "@/lib/duplicates";
import { CSV_CURRENCY, formatDay, formatMoney, moneyForCsv } from "@/lib/format";
import { type Lookups, useLookups } from "@/lib/lookups";
import { useNewParam } from "@/lib/use-new-param";
import { useScope, useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { RouteGate, ScreenHeader } from "./route-gate";

const DAY = 86_400_000;
type Seg = "all" | "repeat" | "new" | "lapsed" | "dup";
function inSeg(c: Customer, seg: string, now: number, dups: ReadonlyMap<string, string[]>) {
  switch (seg as Seg) {
    case "repeat":
      return c.jobsCount >= 2;
    case "new":
      return now - Date.parse(c.createdAt) <= 30 * DAY;
    case "lapsed":
      return c.lastJobAt !== null && now - Date.parse(c.lastJobAt) > 45 * DAY;
    case "dup":
      return dups.has(c.id);
    default:
      return true;
  }
}

const h = columnHelper<Customer>();
function makeColumns(lk: Lookups, showCity: boolean, open: (c: Customer) => void, showMoney: boolean) {
  return [
    h.accessor("name", {
      header: "Customer",
      meta: { label: "Customer", width: "26%" },
      sortFn: "text",
      enableHiding: false,
      cell: (c) => <TextCell strong primary={c.getValue()} secondary={showCity ? lk.city(c.row.original.cityId) : undefined} leading={<PersonAvatar name={c.getValue()} size="md" />} />,
    }),
    h.accessor("phone", { header: "Phone", meta: { label: "Phone", width: "13%", priority: 3 }, enableSorting: false, cell: (c) => (c.getValue() ? <Truncate className="text-sm nums">{c.getValue()}</Truncate> : <Missing label="No phone" />) }),
    h.accessor((c) => c.email ?? "", {
      id: "email",
      header: "Email",
      meta: { label: "Email", width: "20%", priority: 2 },
      sortFn: "text",
      cell: (c) => (c.row.original.email ? <Truncate className="text-sm">{c.row.original.email}</Truncate> : <Missing label="No email" />),
    }),
    h.accessor("jobsCount", { header: "Jobs", meta: { label: "Jobs", width: "5.5rem", priority: 3, align: "right" }, sortFn: "basic", cell: (c) => <NumberCell value={c.getValue()} /> }),
    h.accessor("lifetimeValueMinor", { header: "Total spent", meta: { label: "Total spent", width: "9rem", align: "right" }, sortFn: "basic", cell: (c) => (showMoney ? <MoneyCell minor={c.getValue()} /> : <Missing label="Hidden" />) }),
    h.accessor((c) => c.lastJobAt ?? "", { id: "lastJobAt", header: "Last job", meta: { label: "Last job", width: "9rem" }, sortFn: "text", cell: (c) => <DateCell iso={c.row.original.lastJobAt} empty="No jobs yet" /> }),
    h.display({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { width: "3.5rem", align: "right" },
      enableSorting: false,
      enableHiding: false,
      cell: (c) => (
        <RowActions label={c.row.original.name}>
          <DropdownMenuItem onSelect={() => open(c.row.original)}>Open details</DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={`tel:${c.row.original.phone.replace(/\s/g, "")}`} aria-disabled={!c.row.original.phone} className={c.row.original.phone ? undefined : "pointer-events-none opacity-50"}>
              <Phone aria-hidden />
              Call
            </a>
          </DropdownMenuItem>
          {c.row.original.email ? (
            <DropdownMenuItem asChild>
              <a href={`mailto:${c.row.original.email}`}>
                <Mail aria-hidden />
                Email
              </a>
            </DropdownMenuItem>
          ) : null}
        </RowActions>
      ),
    }),
  ];
}

function AddCustomerSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { persona } = useSession();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const form = useForm<z.input<typeof AddCustomerForm>, unknown, AddCustomerForm>({
    resolver: zodResolver(AddCustomerForm),
    defaultValues: { name: "", phone: "", email: "", cityId: persona.cityId ?? "" },
  });
  const { errors } = form.formState;
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: crm.customers.create,
    onSuccess: ({ customer, created, matchedBy }) => {
      const view = { label: "Open", onClick: () => navigate(`/customers?open=${customer.id}`) };
      if (created) toast.success(`${customer.name} added`, { action: view });
      else toast(`${customer.name} is already a customer`, { description: `Same ${matchedBy === "EMAIL" ? "email" : "phone number"}, so no second record was made.`, action: view });
      form.reset();
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [persona.id, "customers"] }),
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Add a customer"
      description="Customers are added for you when an inquiry books. Use this for a regular customer you agreed with in person or by phone."
      submitLabel="Add customer"
      pending={create.isPending}
      onSubmit={form.handleSubmit((v) => create.mutate(v))}
    >
      <FieldGroup>
        <Field data-invalid={Boolean(errors.name)}>
          <FieldLabel htmlFor="cust-name">Name or company</FieldLabel>
          <Input id="cust-name" autoComplete="name" aria-invalid={Boolean(errors.name)} {...form.register("name")} />
          <FieldError errors={[errors.name]} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.phone)}>
            <FieldLabel htmlFor="cust-phone">Phone</FieldLabel>
            <Input id="cust-phone" type="tel" autoComplete="tel" aria-invalid={Boolean(errors.phone)} {...form.register("phone")} />
            <FieldError errors={[errors.phone]} />
          </Field>
          <Field data-invalid={Boolean(errors.email)}>
            <FieldLabel htmlFor="cust-email">Email (optional)</FieldLabel>
            <Input id="cust-email" type="email" autoComplete="email" spellCheck={false} aria-invalid={Boolean(errors.email)} {...form.register("email")} />
            <FieldError errors={[errors.email]} />
          </Field>
        </div>
        <SelectField
          control={form.control}
          name="cityId"
          label="City"
          placeholder="Choose a city"
          error={errors.cityId}
          options={lk.cities.filter((c) => persona.cityId === null || c.id === persona.cityId).map((c) => ({ value: c.id, label: c.name }))}
        />
      </FieldGroup>
    </FormSheet>
  );
}

function CustomersTable({ customers, registerExport }: { customers: Customer[]; registerExport: (fn: (() => void) | undefined) => void }) {
  const { cityScope, persona } = useSession();
  const lk = useLookups();
  const now = useNow();
  const url = useTableUrlState({ defaultSort: { id: "lastJobAt", desc: true } });
  const { setOpen } = url;
  const open = useMemo(() => (c: Customer) => setOpen(c.id), [setOpen]);
  const showMoney = persona.role !== "STAFF";
  const columns = useMemo(() => makeColumns(lk, cityScope === null, open, showMoney), [lk, cityScope, open, showMoney]);
  const dups = useMemo(() => possibleDuplicates(customers), [customers]);
  const searched = useMemo(() => customers.filter((c) => matches(url.q, c.name, c.phone, c.email, lk.city(c.cityId))), [customers, url.q, lk]);
  const rows = useMemo(() => searched.filter((c) => inSeg(c, url.segment, now, dups)), [searched, url.segment, now, dups]);
  const labels: Record<Seg, string> = { all: "All", repeat: "Repeat", new: "New this month", lapsed: "Lapsed", dup: "Possible duplicates" };
  const current = customers.find((c) => c.id === url.open);

  function exportCsv(list: Customer[]) {
    downloadCsv(
      `customers-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Customer", "Phone", "Email", "City", "Jobs", `Total spent (${CSV_CURRENCY})`, "Last job", "Customer since"],
      list.map((c) => [c.name, c.phone, c.email, lk.city(c.cityId), c.jobsCount, moneyForCsv(c.lifetimeValueMinor), c.lastJobAt ? formatDay(c.lastJobAt) : "", formatDay(c.createdAt)]),
    );
    toast.success(`Downloaded ${list.length} customers`);
  }

  // The header lives above the list (it must not be replaced when the list lands, or the open sheet and its typing would go), so the list hands it the download.
  useEffect(() => {
    registerExport(() => exportCsv(rows));
    return () => registerExport(undefined);
  });

  return (
    <>
      <DataTable
        caption="Customers"
        noun="customers"
        columns={columns}
        data={rows}
        getRowId={(c) => c.id}
        sorting={url.sorting}
        onSortingChange={url.onSortingChange}
        pagination={url.pagination}
        onPaginationChange={url.onPaginationChange}
        isFiltered={Boolean(url.q || url.segment !== "all")}
        onClearFilters={url.clearFilters}
        onRowClick={open}
        activeRowId={url.open}
        panelKey={url.segment}
        panelOrder={Object.keys(labels)}
        segments={
          <SegmentTabs
            label="Show customers"
            noun={["customer", "customers"]}
            value={url.segment}
            onChange={url.setSegment}
            segments={(Object.keys(labels) as Seg[]).map((s) => ({ value: s, label: labels[s], count: searched.filter((c) => inSeg(c, s, now, dups)).length }))}
          />
        }
        filters={<SearchInput value={url.q} onChange={url.setQ} placeholder="Search by name, phone or email…" />}
        bulkActions={(selected) => (
          <button type="button" className={bulkButtonClass} onClick={() => exportCsv(selected)}>
            <Download aria-hidden />
            Export selected
          </button>
        )}
        renderCard={(c, menu) => (
          <div
            className="relative flex flex-col gap-3 rounded-xl border border-border p-4"
          >
            <div className="flex items-start gap-3">
              <PersonAvatar name={c.name} size="lg" />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <CardButton onClick={() => open(c)}>{c.name}</CardButton>
                <span className="truncate text-xs text-muted-foreground">
                  {lk.city(c.cityId)} · {c.jobsCount} {c.jobsCount === 1 ? "job" : "jobs"}
                </span>
              </div>
              <span className="relative z-10">{menu}</span>
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Total spent</span>
              <span className="nums">{showMoney ? formatMoney(c.lifetimeValueMinor) : "Hidden"}</span>
            </div>
          </div>
        )}
      />
      {url.open ? (
        <CustomerProfile
          customerId={url.open}
          row={current}
          lk={lk}
          list={rows}
          all={customers}
          duplicates={dups.get(url.open) ?? []}
          onOpen={(id) => url.setOpen(id)}
          onClose={() => url.setOpen(null)}
        />
      ) : null}
    </>
  );
}

function CustomersHeader({ onExport }: { onExport?: () => void }) {
  const [adding, setAdding] = useNewParam();
  return (
    <>
      <ScreenHeader
        routeId="customers"
        actions={
          <>
            <SecondaryActions actions={[{ label: "Download list", icon: Download, disabled: !onExport, onSelect: () => onExport?.() }]} />
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              Add customer
            </Button>
          </>
        }
      />
      <AddCustomerSheet open={adding} onOpenChange={setAdding} />
    </>
  );
}

function CustomersScreen() {
  const scope = useScope();
  const query = useQuery(queries.customers(scope));
  const exporter = useRef<(() => void) | undefined>(undefined);
  const [canExport, setCanExport] = useState(false);
  // One header, always in the same place in the tree, so the Add customer sheet survives loading, empty and loaded states.
  const registerExport = useCallback((fn: (() => void) | undefined) => {
    exporter.current = fn;
    setCanExport(fn !== undefined);
  }, []);
  return (
    <>
      <CustomersHeader onExport={canExport ? () => exporter.current?.() : undefined} />
      <QueryView
        query={query}
        what="your customers"
        isEmpty={(d) => d.items.length === 0}
        loading={<TableSkeleton label="Loading customers" />}
        empty={
          <EmptyState
            icon={BookUser}
            title="No customers yet"
            description="Someone becomes a customer the first time they book. If they book again, it’s added to the same customer."
            action={<LinkButton to="/customers?new=1" variant="default">Add a customer</LinkButton>}
            secondary={<LinkButton to="/leads">Go to inquiries</LinkButton>}
          />
        }
      >
        {({ items, total }) => (
          <>
            <CustomersTable customers={items} registerExport={registerExport} />
            {total > items.length ? <p className="px-1 text-xs text-muted-foreground">Showing {items.length} of {total} customers.</p> : null}
          </>
        )}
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
