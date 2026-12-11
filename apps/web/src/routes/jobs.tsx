import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Download, MapPin, Plus, SearchX, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import type { JobStatus } from "@dispatchly/shared";
import { api } from "@/api";
import { queries } from "@/api/queries";
import { NewJobForm } from "@/api/schemas";
import type { Job } from "@/api/types";
import { SecondaryActions } from "@/components/header-actions";
import { PersonAvatar } from "@/components/common/person-avatar";
import { bulkButtonClass, DateCell, IdCell, MoneyCell, PersonCell, RowActions, TextCell } from "@/components/data-table/cells";
import { CardButton } from "@/components/data-table/card-button";
import { DataTable } from "@/components/data-table/data-table";
import { columnHelper } from "@/components/data-table/features";
import { FilterSelect, SearchInput, SegmentTabs } from "@/components/data-table/toolbar";
import { JobBoard } from "@/components/jobs/job-board";
import { useJobMutations } from "@/components/jobs/use-job-mutations";
import { matches, useTableUrlState } from "@/components/data-table/url-state";
import { DetailList, DetailSection, DetailSheet, QuickAction } from "@/components/detail-sheet";
import { SelectField } from "@/components/forms/fields";
import { FormSheet } from "@/components/forms/form-sheet";
import { LinkButton } from "@/components/link-button";
import { EmptyState, EmptyStrip, QueryView, TableSkeleton } from "@/components/states/states";
import { JOB_STATUS, JobStatusLabel } from "@/components/status";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { downloadCsv } from "@/lib/csv";
import { CSV_CURRENCY, formatDate, formatDateTime, formatMoney, formatTime, moneyForCsv } from "@/lib/format";
import { type Lookups, useLookups } from "@/lib/lookups";
import { useScope, useSession } from "@/lib/session";
import { useNewParam } from "@/lib/use-new-param";
import { useNow } from "@/lib/use-now";
import { RouteGate, ScreenHeader } from "./route-gate";

const DAY = 86_400_000;
type Seg = "all" | "today" | "upcoming" | "done" | "cancelled";
const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
function inSeg(j: Job, seg: string, now: number) {
  const t = Date.parse(j.startsAt);
  const today = startOfDay(now);
  switch (seg as Seg) {
    case "today":
      return t >= today && t < today + DAY && j.status !== "CANCELLED";
    case "upcoming":
      return t >= today + DAY && j.status === "SCHEDULED";
    case "done":
      return j.status === "DONE" || j.status === "PAID";
    case "cancelled":
      return j.status === "CANCELLED";
    default:
      return true;
  }
}

interface Actions {
  open: (j: Job) => void;
  setStatus: (j: Job, s: JobStatus) => void;
  canEdit: boolean;
}

function JobMenu({ job, actions }: { job: Job; actions: Actions }) {
  return (
    <RowActions label={job.reference}>
      <DropdownMenuItem onSelect={() => actions.open(job)}>Open details</DropdownMenuItem>
      <DropdownMenuItem asChild>
        <a href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(job.address)}`} target="_blank" rel="noreferrer">
          <MapPin aria-hidden />
          Directions
        </a>
      </DropdownMenuItem>
      {actions.canEdit ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={job.status !== "SCHEDULED"} onSelect={() => actions.setStatus(job, "IN_PROGRESS")}>
            Start cleaning
          </DropdownMenuItem>
          <DropdownMenuItem disabled={job.status !== "IN_PROGRESS" && job.status !== "SCHEDULED"} onSelect={() => actions.setStatus(job, "DONE")}>
            Mark as finished
          </DropdownMenuItem>
          <DropdownMenuItem disabled={job.status !== "SCHEDULED"} onSelect={() => actions.setStatus(job, "CANCELLED")}>
            Cancel job
          </DropdownMenuItem>
        </>
      ) : null}
    </RowActions>
  );
}

const h = columnHelper<Job>();
function makeColumns(lk: Lookups, opts: { crew: boolean; showCity: boolean }, actions: Actions) {
  return [
    h.accessor("reference", { header: "Job", meta: { label: "Job", width: "7rem", priority: 3 }, sortFn: "alphanumeric", cell: (c) => <IdCell>{c.getValue()}</IdCell> }),
    h.accessor("customerName", {
      header: "Customer",
      meta: { label: "Customer", width: "26%" },
      sortFn: "text",
      enableHiding: false,
      cell: (c) => <TextCell strong primary={c.getValue()} secondary={c.row.original.address} leading={<PersonAvatar name={c.getValue()} size="md" />} />,
    }),
    h.accessor((j) => lk.service(j.serviceId), {
      id: "service",
      header: "Cleaning",
      meta: { label: "Cleaning", width: "13%", priority: 3 },
      sortFn: "text",
      cell: (c) => <TextCell primary={c.getValue()} secondary={opts.showCity ? lk.city(c.row.original.cityId) : undefined} />,
    }),
    h.accessor("startsAt", {
      header: "When",
      meta: { label: "When", width: "10rem" },
      sortFn: "text",
      cell: (c) => <DateCell iso={c.getValue()} withTime />,
    }),
    ...(opts.crew
      ? []
      : [
          h.accessor((j) => lk.person(j.assigneeId) ?? "", {
            id: "crew",
            header: "Cleaner",
            meta: { label: "Cleaner", width: "16%", priority: 2 },
            sortFn: "text",
            cell: (c) => <PersonCell name={lk.person(c.row.original.assigneeId)} />,
          }),
        ]),
    h.accessor("status", { header: "Status", meta: { label: "Status", width: "9rem" }, sortFn: "text", cell: (c) => <JobStatusLabel status={c.getValue()} /> }),
    ...(opts.crew
      ? []
      : [
          h.accessor((j) => j.priceMinor ?? 0, {
            id: "price",
            header: "Price",
            meta: { label: "Price", width: "8.5rem", priority: 2, align: "right" as const },
            sortFn: "basic",
            cell: (c) => <MoneyCell minor={c.row.original.priceMinor} />,
          }),
        ]),
    h.display({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { width: "3.5rem", align: "right" },
      enableSorting: false,
      enableHiding: false,
      cell: (c) => <JobMenu job={c.row.original} actions={actions} />,
    }),
  ];
}

function NewJobSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { persona } = useSession();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const [tomorrow] = useState(() => new Date(Date.now() + DAY).toISOString().slice(0, 10));
  const form = useForm<z.input<typeof NewJobForm>, unknown, NewJobForm>({
    resolver: zodResolver(NewJobForm),
    defaultValues: { customerName: "", address: "", cityId: persona.cityId ?? "", serviceId: "", assigneeId: "", date: tomorrow, time: "09:00", price: "" as unknown as number },
  });
  const { errors } = form.formState;
  const cityId = useWatch({ control: form.control, name: "cityId" });
  const staff = useQuery({ ...queries.staff(useScope()), enabled: open });
  const create = useMutation({
    mutationFn: ({ date, time, price, ...rest }: NewJobForm) => api.jobs.create({ ...rest, startsAt: new Date(`${date}T${time}:00`).toISOString(), priceMinor: Math.round(price * 100) }),
    onSuccess: (j) => {
      toast.success(`${j.reference} booked for ${formatDateTime(j.startsAt)}`, { description: `${lk.person(j.assigneeId)} can see it on their Today page now.` });
      form.reset();
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => Promise.all(["jobs", "dashboard"].map((k) => queryClient.invalidateQueries({ queryKey: [persona.id, k] }))),
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Book a job"
      description="Put a cleaning on someone’s day. They’ll see it on their Today page straight away."
      submitLabel="Book job"
      pending={create.isPending}
      onSubmit={form.handleSubmit((v) => create.mutate(v))}
    >
      <FieldGroup>
        <Field data-invalid={Boolean(errors.customerName)}>
          <FieldLabel htmlFor="job-customer">Customer</FieldLabel>
          <Input id="job-customer" autoComplete="off" aria-invalid={Boolean(errors.customerName)} {...form.register("customerName")} />
          <FieldError errors={[errors.customerName]} />
        </Field>
        <Field data-invalid={Boolean(errors.address)}>
          <FieldLabel htmlFor="job-address">Address</FieldLabel>
          <Input id="job-address" autoComplete="street-address" aria-invalid={Boolean(errors.address)} {...form.register("address")} />
          <FieldError errors={[errors.address]} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            control={form.control}
            name="cityId"
            label="City"
            placeholder="Choose a city"
            error={errors.cityId}
            options={lk.cities.filter((c) => persona.cityId === null || c.id === persona.cityId).map((c) => ({ value: c.id, label: c.name }))}
          />
          <SelectField control={form.control} name="serviceId" label="Type of cleaning" placeholder="Choose a cleaning" error={errors.serviceId} options={lk.services.map((s) => ({ value: s.id, label: s.name }))} />
        </div>
        <SelectField
          control={form.control}
          name="assigneeId"
          label="Cleaner"
          placeholder={cityId ? "Choose who does it" : "Choose a city first"}
          error={errors.assigneeId}
          options={(staff.data ?? []).filter((p) => p.active && p.kind !== "CITY_MANAGER" && (!cityId || p.cityId === cityId)).map((p) => ({ value: p.id, label: p.name }))}
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field data-invalid={Boolean(errors.date)}>
            <FieldLabel htmlFor="job-date">Date</FieldLabel>
            <Input id="job-date" type="date" aria-invalid={Boolean(errors.date)} {...form.register("date")} />
            <FieldError errors={[errors.date]} />
          </Field>
          <Field data-invalid={Boolean(errors.time)}>
            <FieldLabel htmlFor="job-time">Start</FieldLabel>
            <Input id="job-time" type="time" step={900} aria-invalid={Boolean(errors.time)} {...form.register("time")} />
            <FieldError errors={[errors.time]} />
          </Field>
          <Field data-invalid={Boolean(errors.price)}>
            <FieldLabel htmlFor="job-price">Price (₱)</FieldLabel>
            <Input id="job-price" inputMode="decimal" placeholder="2450.00" aria-invalid={Boolean(errors.price)} {...form.register("price")} />
            <FieldError errors={[errors.price]} />
          </Field>
        </div>
      </FieldGroup>
    </FormSheet>
  );
}

function JobDetail({ job, lk, actions, onClose }: { job: Job | undefined; lk: Lookups; actions: Actions; onClose: () => void }) {
  if (!job) return null;
  const crew = lk.person(job.assigneeId);
  return (
    <DetailSheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={job.customerName}
      subtitle={`${job.reference} · ${lk.service(job.serviceId)} in ${lk.city(job.cityId)}`}
      avatarName={job.customerName}
      status={<JobStatusLabel status={job.status} />}
      quickActions={
        <QuickAction href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(job.address)}`} label="Directions">
          <MapPin aria-hidden />
        </QuickAction>
      }
      footer={
        actions.canEdit && (job.status === "SCHEDULED" || job.status === "IN_PROGRESS") ? (
          <>
            {job.status === "SCHEDULED" ? (
              <Button variant="outline" onClick={() => actions.setStatus(job, "CANCELLED")}>
                Cancel job
              </Button>
            ) : null}
            <Button onClick={() => actions.setStatus(job, job.status === "SCHEDULED" ? "IN_PROGRESS" : "DONE")}>{job.status === "SCHEDULED" ? "Start cleaning" : "Mark as finished"}</Button>
          </>
        ) : null
      }
    >
      <DetailSection title="The visit">
        <DetailList
          items={[
            { label: "Address", value: job.address },
            { label: "Starts", value: formatDateTime(job.startsAt) },
            { label: "Ends", value: formatTime(job.endsAt) },
            ...(job.priceMinor === undefined ? [] : [{ label: "Price", value: formatMoney(job.priceMinor) }]),
          ]}
        />
      </DetailSection>
      <DetailSection title="Cleaner">
        <div className="flex items-center gap-3">
          {crew ? <PersonAvatar name={crew} size="lg" /> : null}
          <span className="text-sm font-medium">{crew ?? "Unassigned"}</span>
        </div>
      </DetailSection>
    </DetailSheet>
  );
}

function JobsTable({ jobs }: { jobs: Job[] }) {
  const { persona, cityScope } = useSession();
  const lk = useLookups();
  const now = useNow();
  const url = useTableUrlState({ defaultSort: { id: "startsAt", desc: true } });
  const crewFilter = url.filter("crew");
  const isCrew = persona.role === "STAFF" || persona.role === "SUBCONTRACTOR";
  const { status } = useJobMutations();
  const { setOpen } = url;
  const { mutate } = status;
  const actions: Actions = useMemo(() => ({ open: (j) => setOpen(j.id), setStatus: (job, s: JobStatus) => mutate({ job, status: s }), canEdit: true }), [setOpen, mutate]);
  // Week filter from the dashboard chart: (from, to] on the start time.
  const from = url.filter("from");
  const to = url.filter("to");
  const view = !isCrew && url.filter("view") === "board" ? "board" : "list";
  const showCity = cityScope === null && !isCrew;
  const columns = useMemo(() => makeColumns(lk, { crew: isCrew, showCity }, actions), [lk, isCrew, showCity, actions]);

  const searched = useMemo(
    () =>
      jobs.filter(
        (j) =>
          matches(url.q, j.reference, j.customerName, j.address, lk.service(j.serviceId), lk.person(j.assigneeId)) &&
          (crewFilter === null || j.assigneeId === crewFilter) &&
          (from === null || j.startsAt > from) &&
          (to === null || j.startsAt <= to),
      ),
    [jobs, url.q, crewFilter, lk, from, to],
  );
  const segs: Seg[] = ["all", "today", "upcoming", "done", "cancelled"];
  const labels: Record<Seg, string> = { all: "All", today: "Today", upcoming: "Coming up", done: "Finished", cancelled: "Cancelled" };
  const rows = useMemo(() => searched.filter((j) => inSeg(j, url.segment, now)), [searched, url.segment, now]);
  const crewOptions = lk.people.filter((p) => jobs.some((j) => j.assigneeId === p.id)).map((p) => ({ value: p.id, label: p.name }));

  function exportCsv(list: Job[]) {
    downloadCsv(
      `jobs-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Job", "Customer", "Address", "City", "Service", "Starts", "Cleaner", "Status", `Price (${CSV_CURRENCY})`],
      list.map((j) => [j.reference, j.customerName, j.address, lk.city(j.cityId), lk.service(j.serviceId), formatDateTime(j.startsAt), lk.person(j.assigneeId), JOB_STATUS[j.status].label, j.priceMinor === undefined ? "" : moneyForCsv(j.priceMinor)]),
    );
    toast.success(`Downloaded ${list.length} jobs`);
  }

  const weekChip =
    from && to ? (
      <button
        type="button"
        onClick={() => (url.setFilter("from", null), url.setFilter("to", null))}
        className="inline-flex h-9 shrink-0 items-center pointer-coarse:h-11 gap-1.5 rounded-full bg-ink pr-2.5 pl-3.5 text-sm font-medium text-ink-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Week of {formatDate(new Date(Date.parse(from) + DAY).toISOString())}
        <X aria-hidden className="size-4" />
        <span className="sr-only">, remove this filter</span>
      </button>
    ) : null;
  const toolbar = (
    <>
      {weekChip}
      <SearchInput value={url.q} onChange={url.setQ} placeholder="Search by customer or address…" />
      {isCrew ? null : <FilterSelect label="Cleaner" value={crewFilter} onChange={(v) => url.setFilter("crew", v)} anyLabel="All cleaners" options={crewOptions} />}
    </>
  );
  const viewToggle = isCrew ? undefined : (
    <SegmentTabs
      label="Show jobs as"
      value={view}
      onChange={(v) => url.setFilter("view", v === "board" ? "board" : null)}
      segments={[
        { value: "list", label: "List" },
        { value: "board", label: "Board" },
      ]}
    />
  );

  if (view === "board") {
    // The board shows what's moving: last week through the next two weeks, unless a week was picked.
    const today = startOfDay(now);
    const windowed = searched.filter((j) => j.status !== "CANCELLED" && (from ? true : Date.parse(j.startsAt) >= today - 7 * DAY && Date.parse(j.startsAt) < today + 15 * DAY));
    return (
      <>
        <JobsHeader onExport={() => exportCsv(windowed)} viewToggle={viewToggle} />
        <div className="grid gap-4">
          {windowed.length === 0 ? (
            <EmptyStrip
              icon={SearchX}
              title={url.q || crewFilter || from ? "No jobs match." : "No jobs on the board."}
              description={url.q || crewFilter || from ? "Nothing fits the search or filters you chose." : "Jobs from last week to two weeks ahead show up here."}
              action={
                url.q || crewFilter || from ? (
                  <Button variant="secondary" className="h-9 rounded-full px-4" onClick={url.clearFilters}>
                    Clear filters
                  </Button>
                ) : undefined
              }
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {toolbar}
            <p className="ml-auto text-xs text-muted-foreground">{from ? "Jobs in the week you picked." : "Jobs from last week to two weeks ahead."} Drag a card, or press Space on it, to move it.</p>
          </div>
          <JobBoard jobs={windowed} lk={lk} canEdit showMoney={persona.role !== "SUBCONTRACTOR"} onOpen={(j) => url.setOpen(j.id)} />
        </div>
        <JobDetail job={jobs.find((j) => j.id === url.open)} lk={lk} actions={actions} onClose={() => url.setOpen(null)} />
      </>
    );
  }

  return (
    <>
      <JobsHeader onExport={() => exportCsv(rows)} viewToggle={viewToggle} />
      <DataTable
        caption="Jobs"
        noun="jobs"
        columns={columns}
        data={rows}
        getRowId={(j) => j.id}
        sorting={url.sorting}
        onSortingChange={url.onSortingChange}
        pagination={url.pagination}
        onPaginationChange={url.onPaginationChange}
        isFiltered={Boolean(url.q || crewFilter || from || url.segment !== "all")}
        onClearFilters={url.clearFilters}
        onRowClick={(j) => url.setOpen(j.id)}
        activeRowId={url.open}
        panelKey={url.segment}
        panelOrder={segs}
        segments={<SegmentTabs label="Show jobs" noun={["job", "jobs"]} value={url.segment} onChange={url.setSegment} segments={segs.map((s) => ({ value: s, label: labels[s], count: searched.filter((j) => inSeg(j, s, now)).length }))} />}
        filters={toolbar}
        bulkActions={(selected) => (
          <button type="button" className={bulkButtonClass} onClick={() => exportCsv(selected)}>
            <Download aria-hidden />
            Export selected
          </button>
        )}
        renderCard={(j, menu) => (
          <div
            className="relative flex flex-col gap-3 rounded-xl border border-border p-4"
          >
            <div className="flex items-start gap-3">
              <PersonAvatar name={j.customerName} size="lg" />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <CardButton onClick={() => url.setOpen(j.id)}>{j.customerName}</CardButton>
                <span className="truncate text-xs text-muted-foreground">
                  {j.reference} · {lk.service(j.serviceId)}
                </span>
              </div>
              <span className="relative z-10">{menu}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-sm">
              <span className="whitespace-nowrap nums">{formatDateTime(j.startsAt)}</span>
              <JobStatusLabel status={j.status} />
            </div>
          </div>
        )}
      />
      <JobDetail job={jobs.find((j) => j.id === url.open)} lk={lk} actions={actions} onClose={() => url.setOpen(null)} />
    </>
  );
}

function JobsHeader({ onExport, viewToggle }: { onExport?: () => void; viewToggle?: React.ReactNode }) {
  const { persona } = useSession();
  const [adding, setAdding] = useNewParam();
  const canBook = persona.role === "ADMIN" || persona.role === "CITY_MANAGER";
  return (
    <>
      <ScreenHeader
        routeId="jobs"
        actions={
          <>
            {viewToggle}
            {/* With nothing to book, the download is the only action and stays a button. */}
            {canBook ? (
              <SecondaryActions actions={[{ label: "Download list", icon: Download, disabled: !onExport, onSelect: () => onExport?.() }]} />
            ) : (
              <Button variant="outline" onClick={onExport} disabled={!onExport}>
                <Download aria-hidden />
                Download list
              </Button>
            )}
            {canBook ? (
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                Book a job
              </Button>
            ) : null}
          </>
        }
      />
      {canBook ? <NewJobSheet open={adding} onOpenChange={setAdding} /> : null}
    </>
  );
}

function JobsScreen() {
  const scope = useScope();
  const { persona } = useSession();
  const query = useQuery(queries.jobs(scope));
  const isCrew = persona.role === "STAFF" || persona.role === "SUBCONTRACTOR";
  const withHeader = (n: React.ReactNode) => (
    <>
      <JobsHeader />
      {n}
    </>
  );
  return (
    <QueryView
      query={query}
      what="your jobs"
      isEmpty={(d) => d.length === 0}
      loading={withHeader(<TableSkeleton label="Loading jobs" />)}
      wrap={withHeader}
      empty={withHeader(
        <EmptyState
          icon={ClipboardList}
          title={isCrew ? "No jobs for you yet" : "No jobs yet"}
          description={isCrew ? "When your manager books you for a cleaning, it shows up here and on your Today page." : "A job appears here once a customer agrees to a price and you book it for a cleaner."}
          action={isCrew ? <LinkButton to="/today">Go to Today</LinkButton> : <LinkButton to="/jobs?new=1" variant="default">Book a job</LinkButton>}
          secondary={isCrew ? undefined : <LinkButton to="/leads">Go to inquiries</LinkButton>}
        />,
      )}
    >
      {(jobs) => <JobsTable jobs={jobs} />}
    </QueryView>
  );
}

export default function JobsRoute() {
  return (
    <RouteGate routeId="jobs">
      <JobsScreen />
    </RouteGate>
  );
}
