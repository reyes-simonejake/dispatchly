import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HardHat, Phone, Plus } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { api } from "@/api";
import { queries } from "@/api/queries";
import { AddStaffForm } from "@/api/schemas";
import type { StaffMember } from "@/api/types";
import { PersonAvatar } from "@/components/common/person-avatar";
import { Missing, NumberCell, RowActions, TextCell, Truncate } from "@/components/data-table/cells";
import { DataTable } from "@/components/data-table/data-table";
import { columnHelper } from "@/components/data-table/features";
import { SearchInput, SegmentTabs } from "@/components/data-table/toolbar";
import { matches, useTableUrlState } from "@/components/data-table/url-state";
import { DetailList, DetailSection, DetailSheet, QuickAction } from "@/components/detail-sheet";
import { SelectField } from "@/components/forms/fields";
import { FormSheet } from "@/components/forms/form-sheet";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView, TableSkeleton } from "@/components/states/states";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { STAFF_KIND } from "@/lib/labels";
import { type Lookups, useLookups } from "@/lib/lookups";
import { useScope, useSession } from "@/lib/session";
import { RouteGate, ScreenHeader } from "./route-gate";

type Seg = "all" | "STAFF" | "SUBCONTRACTOR" | "CITY_MANAGER" | "inactive";
const inSeg = (s: StaffMember, seg: string) => (seg === "all" ? true : seg === "inactive" ? !s.active : s.active && s.kind === seg);

interface Actions {
  open: (s: StaffMember) => void;
  setActive: (s: StaffMember, active: boolean) => void;
}

const h = columnHelper<StaffMember>();
function makeColumns(lk: Lookups, showCity: boolean, actions: Actions) {
  return [
    h.accessor("name", {
      header: "Name",
      meta: { label: "Name", width: "26%" },
      sortFn: "text",
      enableHiding: false,
      cell: (c) => <TextCell strong primary={c.getValue()} secondary={STAFF_KIND[c.row.original.kind]} leading={<PersonAvatar name={c.getValue()} size="md" />} />,
    }),
    ...(showCity ? [h.accessor((s) => lk.city(s.cityId), { id: "city", header: "City", meta: { label: "City", width: "11%", priority: 3 }, sortFn: "text", cell: (c) => <span className="text-sm">{c.getValue()}</span> })] : []),
    h.accessor((s) => s.serviceIds.map((id) => lk.service(id)).join(", "), {
      id: "covers",
      header: "Cleanings they do",
      meta: { label: "Cleanings they do", width: "28%", priority: 2 },
      enableSorting: false,
      cell: (c) => (c.getValue() ? <Truncate className="text-sm">{c.getValue()}</Truncate> : <span className="text-sm text-muted-foreground">Manages the city</span>),
    }),
    h.accessor("phone", { header: "Phone", meta: { label: "Phone", width: "13%", priority: 3 }, enableSorting: false, cell: (c) => (c.getValue() ? <Truncate className="text-sm nums">{c.getValue()}</Truncate> : <Missing label="No phone" />) }),
    h.accessor("weeklyHours", { header: "Hours a week", meta: { label: "Hours a week", width: "8rem", priority: 2, align: "right" }, sortFn: "basic", cell: (c) => <NumberCell value={c.getValue()} /> }),
    h.accessor("active", {
      header: "Status",
      meta: { label: "Status", width: "10.5rem" },
      sortFn: "basic",
      cell: (c) => (c.getValue() ? <Status tone="normal" label="Working" /> : <Status tone="closed" label="Not working now" />),
    }),
    h.display({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { width: "3.5rem", align: "right" },
      enableSorting: false,
      enableHiding: false,
      cell: (c) => (
        <RowActions label={c.row.original.name}>
          <DropdownMenuItem onSelect={() => actions.open(c.row.original)}>Open details</DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={`tel:${c.row.original.phone.replace(/\s/g, "")}`}>
              <Phone aria-hidden />
              Call
            </a>
          </DropdownMenuItem>
          {c.row.original.kind === "CITY_MANAGER" ? null : (
            <DropdownMenuItem onSelect={() => actions.setActive(c.row.original, !c.row.original.active)}>{c.row.original.active ? "Mark inactive" : "Mark active"}</DropdownMenuItem>
          )}
        </RowActions>
      ),
    }),
  ];
}

function AddStaffSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { persona } = useSession();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const form = useForm<z.input<typeof AddStaffForm>, unknown, AddStaffForm>({
    resolver: zodResolver(AddStaffForm),
    defaultValues: { name: "", phone: "", kind: "STAFF", cityId: persona.cityId ?? "", serviceIds: [], weeklyHours: 30 },
  });
  const { errors } = form.formState;
  const create = useMutation({
    mutationFn: api.staff.create,
    onSuccess: (s) => {
      toast.success(`${s.name} added`, { description: "They can now get inquiries and jobs in their city." });
      form.reset();
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => Promise.all(["staff", "reference"].map((k) => queryClient.invalidateQueries({ queryKey: [persona.id, k] }))),
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Add someone to your team"
      description="They’ll get inquiries and jobs in their city, for the cleanings they do."
      submitLabel="Add to team"
      pending={create.isPending}
      onSubmit={form.handleSubmit((v) => create.mutate(v))}
    >
      <FieldGroup>
        <Field data-invalid={Boolean(errors.name)}>
          <FieldLabel htmlFor="staff-name">Name</FieldLabel>
          <Input id="staff-name" autoComplete="off" aria-invalid={Boolean(errors.name)} {...form.register("name")} />
          <FieldError errors={[errors.name]} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.phone)}>
            <FieldLabel htmlFor="staff-phone">Phone</FieldLabel>
            <Input id="staff-phone" type="tel" aria-invalid={Boolean(errors.phone)} {...form.register("phone")} />
            <FieldError errors={[errors.phone]} />
          </Field>
          <Field data-invalid={Boolean(errors.weeklyHours)}>
            <FieldLabel htmlFor="staff-hours">Hours a week</FieldLabel>
            <Input id="staff-hours" inputMode="numeric" aria-invalid={Boolean(errors.weeklyHours)} {...form.register("weeklyHours")} />
            <FieldError errors={[errors.weeklyHours]} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            control={form.control}
            name="kind"
            label="Type"
            placeholder="Choose one"
            error={errors.kind}
            options={[
              { value: "STAFF", label: STAFF_KIND.STAFF },
              { value: "SUBCONTRACTOR", label: STAFF_KIND.SUBCONTRACTOR },
            ]}
          />
          <SelectField
            control={form.control}
            name="cityId"
            label="City"
            placeholder="Choose a city"
            error={errors.cityId}
            options={lk.cities.filter((c) => persona.cityId === null || c.id === persona.cityId).map((c) => ({ value: c.id, label: c.name }))}
          />
        </div>
        <Controller
          control={form.control}
          name="serviceIds"
          render={({ field }) => (
            <FieldSet data-invalid={Boolean(errors.serviceIds)}>
              <FieldLegend variant="label">Cleanings they do</FieldLegend>
              <div className="grid gap-3 sm:grid-cols-2">
                {lk.services.map((s) => (
                  <Field key={s.id} orientation="horizontal">
                    <Checkbox
                      id={`svc-${s.id}`}
                      checked={field.value.includes(s.id)}
                      onCheckedChange={(v) => field.onChange(v === true ? [...field.value, s.id] : field.value.filter((x) => x !== s.id))}
                    />
                    <FieldLabel htmlFor={`svc-${s.id}`} className="font-normal">
                      {s.name}
                    </FieldLabel>
                  </Field>
                ))}
              </div>
              <FieldError errors={[errors.serviceIds]} />
            </FieldSet>
          )}
        />
      </FieldGroup>
    </FormSheet>
  );
}

function StaffTable({ staff }: { staff: StaffMember[] }) {
  const { persona, cityScope } = useSession();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const url = useTableUrlState({ defaultSort: { id: "name", desc: false } });
  const toggle = useMutation({
    mutationFn: ({ s, active }: { s: StaffMember; active: boolean }) => api.staff.setActive(s.id, active),
    onSuccess: (s) =>
      toast.success(`${s.name} is ${s.active ? "back at work" : "marked as not working"}`, {
        description: s.active ? undefined : "They keep existing jobs but get no new ones.",
        action: s.active ? undefined : { label: "Undo", onClick: () => toggle.mutate({ s, active: true }) },
      }),
    onError: (e) => toast.error(e.message),
    onSettled: () => Promise.all(["staff", "dashboard"].map((k) => queryClient.invalidateQueries({ queryKey: [persona.id, k] }))),
  });
  const { setOpen } = url;
  const { mutate } = toggle;
  const actions: Actions = useMemo(() => ({ open: (s) => setOpen(s.id), setActive: (s, active) => mutate({ s, active }) }), [setOpen, mutate]);
  const columns = useMemo(() => makeColumns(lk, cityScope === null, actions), [lk, cityScope, actions]);
  const searched = useMemo(() => staff.filter((s) => matches(url.q, s.name, s.phone, lk.city(s.cityId), ...s.serviceIds.map((id) => lk.service(id)))), [staff, url.q, lk]);
  const rows = useMemo(() => searched.filter((s) => inSeg(s, url.segment)), [searched, url.segment]);
  const labels: Record<Seg, string> = { all: "All", STAFF: "Employees", SUBCONTRACTOR: "Subcontractors", CITY_MANAGER: "Managers", inactive: "Inactive" };
  const current = staff.find((s) => s.id === url.open);

  return (
    <>
      <StaffHeader />
      <DataTable
        caption="Your team"
        noun="people"
        columns={columns}
        data={rows}
        getRowId={(s) => s.id}
        sorting={url.sorting}
        onSortingChange={url.onSortingChange}
        pagination={url.pagination}
        onPaginationChange={url.onPaginationChange}
        isFiltered={Boolean(url.q || url.segment !== "all")}
        onClearFilters={url.clearFilters}
        onRowClick={actions.open}
        activeRowId={url.open}
        panelKey={url.segment}
        panelOrder={Object.keys(labels)}
        segments={
          <SegmentTabs
            label="Show team"
            noun={["person", "people"]}
            value={url.segment}
            onChange={url.setSegment}
            segments={(Object.keys(labels) as Seg[]).map((s) => ({ value: s, label: labels[s], count: searched.filter((m) => inSeg(m, s)).length }))}
          />
        }
        filters={<SearchInput value={url.q} onChange={url.setQ} placeholder="Search by name or phone…" />}
        renderCard={(s, menu) => (
          <div
            role="button"
            tabIndex={0}
            onClick={() => actions.open(s)}
            onKeyDown={(e) => e.key === "Enter" && actions.open(s)}
            className="flex flex-col gap-3 rounded-xl border border-border p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <div className="flex items-start gap-3">
              <PersonAvatar name={s.name} size="lg" />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate font-medium">{s.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {STAFF_KIND[s.kind]} · {lk.city(s.cityId)}
                </span>
              </div>
              {menu}
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground nums">{s.weeklyHours} hours a week</span>
              {s.active ? <Status tone="normal" label="Working" /> : <Status tone="closed" label="Not working now" />}
            </div>
          </div>
        )}
      />
      {current ? (
        <DetailSheet
          open
          onOpenChange={(o) => !o && url.setOpen(null)}
          title={current.name}
          subtitle={`${STAFF_KIND[current.kind]} in ${lk.city(current.cityId)}`}
          avatarName={current.name}
          status={current.active ? <Status tone="normal" label="Working" /> : <Status tone="closed" label="Not working now" />}
          quickActions={
            <QuickAction href={`tel:${current.phone.replace(/\s/g, "")}`} label={`Call ${current.name}`}>
              <Phone aria-hidden />
            </QuickAction>
          }
          footer={
            current.kind === "CITY_MANAGER" ? null : (
              <Button variant="outline" onClick={() => actions.setActive(current, !current.active)}>
                {current.active ? "Mark inactive" : "Mark active"}
              </Button>
            )
          }
        >
          <DetailSection title="Their work">
            <DetailList
              items={[
                { label: "Cleanings they do", value: current.serviceIds.length ? current.serviceIds.map((id) => lk.service(id)).join(", ") : "Management" },
                { label: "Hours a week", value: String(current.weeklyHours) },
                { label: "Phone", value: current.phone },
              ]}
            />
          </DetailSection>
        </DetailSheet>
      ) : null}
    </>
  );
}

function StaffHeader() {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <ScreenHeader
        routeId="staff"
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            Add team member
          </Button>
        }
      />
      <AddStaffSheet open={adding} onOpenChange={setAdding} />
    </>
  );
}

function StaffScreen() {
  const scope = useScope();
  const query = useQuery(queries.staff(scope));
  const withHeader = (n: ReactNode) => (
    <>
      <StaffHeader />
      {n}
    </>
  );
  return (
    <QueryView
      query={query}
      what="your team"
      isEmpty={(d) => d.length === 0}
      loading={withHeader(<TableSkeleton label="Loading team" />)}
      wrap={withHeader}
      empty={withHeader(
        <EmptyState
          icon={HardHat}
          title="No one on your team yet"
          description="Add your cleaners and partner teams, with the city they work in and the cleanings they do. Then inquiries and jobs can go to them."
          action={<LinkButton to="/settings">Go to settings</LinkButton>}
        />,
      )}
    >
      {(rows) => <StaffTable staff={rows} />}
    </QueryView>
  );
}

export default function StaffRoute() {
  return (
    <RouteGate routeId="staff">
      <StaffScreen />
    </RouteGate>
  );
}
