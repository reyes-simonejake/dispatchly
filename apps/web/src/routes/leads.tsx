import type { InboxLead } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, ExternalLink, Inbox, Mail, MessageSquareText, Phone, Plus, UserRoundPlus } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { toast } from "sonner";
import { api } from "@/api";
import { queries } from "@/api/queries";
import { AddLeadForm } from "@/api/schemas";
import { PersonAvatar } from "@/components/common/person-avatar";
import { NameHoverCard } from "@/components/common/name-hover-card";
import { bulkButtonClass, DateCell, PersonCell, RowActions, TextCell } from "@/components/data-table/cells";
import { DataTable } from "@/components/data-table/data-table";
import { columnHelper } from "@/components/data-table/features";
import { SavedViews } from "@/components/data-table/saved-views";
import { FilterSelect, SearchInput, SegmentTabs } from "@/components/data-table/toolbar";
import { matches, useTableUrlState } from "@/components/data-table/url-state";
import { LeadDetail } from "@/components/leads/lead-detail";
import { OwnerPicker } from "@/components/leads/owner-picker";
import { LeadStatusPicker } from "@/components/leads/status-picker";
import { useLeadMutations } from "@/components/leads/use-lead-mutations";
import { SelectField } from "@/components/forms/fields";
import { FormSheet } from "@/components/forms/form-sheet";
import { LinkButton } from "@/components/link-button";
import { PageHeader } from "@/components/page-header";
import { EmptyState, QueryView, TableSkeleton } from "@/components/states/states";
import { LEAD_STATUS, LeadStatusLabel, SlaStatus, Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { downloadCsv } from "@/lib/csv";
import { CHANNEL } from "@/lib/labels";
import { formatDateTime, formatWhen } from "@/lib/format";
import { BOOKING_PATH } from "@/lib/attribution";
import { type Lookups, useLookups } from "@/lib/lookups";
import { useScope, useSession } from "@/lib/session";
import { useNewParam } from "@/lib/use-new-param";
import { useNow } from "@/lib/use-now";
import { RouteGate } from "./route-gate";

const isOpen = (l: InboxLead) => l.status === "NEW" || l.status === "ASSIGNED";
const isClosed = (l: InboxLead) => l.status === "BOOKED" || l.status === "LOST";
const replyMinutes = (l: InboxLead) => (l.firstReplyAt ? Math.round((Date.parse(l.firstReplyAt) - Date.parse(l.createdAt)) / 60_000) : null);
const dueMs = (l: InboxLead) => (l.sla.dueAt ? Date.parse(l.sla.dueAt) : null);

type Segment = "all" | "new" | "risk" | "overdue" | "closed";
function inSegment(l: InboxLead, seg: string, now: number): boolean {
  const due = dueMs(l);
  const left = due === null ? Number.POSITIVE_INFINITY : (due - now) / 60_000;
  switch (seg as Segment) {
    case "new":
      return l.status === "NEW";
    case "risk":
      return isOpen(l) && left >= 0 && left <= 15;
    case "overdue":
      return isOpen(l) && left < 0;
    case "closed":
      return isClosed(l);
    default:
      return true;
  }
}

function FirstReply({ lead, urgent = true }: { lead: InboxLead; urgent?: boolean }) {
  if (isOpen(lead)) return lead.sla.dueAt ? <SlaStatus dueAt={lead.sla.dueAt} urgent={urgent} /> : <Status tone="atRisk" label="Not assigned" />;
  const m = replyMinutes(lead);
  return <span className="text-sm text-muted-foreground nums">{m === null ? "No reply noted" : `Replied in ${m} min`}</span>;
}

interface Actions {
  open: (lead: InboxLead) => void;
  contact: (lead: InboxLead) => void;
  setStatus: (lead: InboxLead, status: InboxLead["status"]) => void;
  assign: (lead: InboxLead, assigneeId: string | null) => void;
}

const tel = (phone: string) => `tel:${phone.replace(/\s/g, "")}`;

function LeadMenu({ lead, actions }: { lead: InboxLead; actions: Actions }) {
  return (
    <RowActions label={lead.customerName}>
      <DropdownMenuItem onSelect={() => actions.open(lead)}>{__USE_MOCKS__ ? "Open and reply" : "Open"}</DropdownMenuItem>
      <DropdownMenuItem asChild>
        <a href={tel(lead.phone)}>
          <Phone aria-hidden />
          Call {lead.phone}
        </a>
      </DropdownMenuItem>
      {lead.email ? (
        <DropdownMenuItem asChild>
          <a href={`mailto:${lead.email}`}>
            <Mail aria-hidden />
            Email
          </a>
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!isOpen(lead) || !lead.assigneeId} onSelect={() => actions.contact(lead)}>
        Mark as replied
      </DropdownMenuItem>
      {__USE_MOCKS__ ? (
        <DropdownMenuItem disabled={isClosed(lead)} onSelect={() => actions.setStatus(lead, "LOST")}>
          Didn’t book
        </DropdownMenuItem>
      ) : null}
    </RowActions>
  );
}

/** Right-click menu: the same actions as ⋯, plus handing over to someone. */
function LeadContextMenu({ lead, actions, lk }: { lead: InboxLead; actions: Actions; lk: Lookups }) {
  return (
    <>
      <ContextMenuItem onSelect={() => actions.open(lead)}>
        <MessageSquareText aria-hidden />
        {__USE_MOCKS__ ? "Open and reply" : "Open"}
      </ContextMenuItem>
      <ContextMenuItem asChild>
        <a href={tel(lead.phone)}>
          <Phone aria-hidden />
          Call {lead.phone}
        </a>
      </ContextMenuItem>
      {__USE_MOCKS__ ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <UserRoundPlus aria-hidden />
            Give to
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="max-h-72 w-56 overflow-y-auto">
            {lk.people.map((p) => (
              <ContextMenuItem key={p.id} disabled={p.id === lead.assigneeId} onSelect={() => actions.assign(lead, p.id)}>
                <PersonAvatar name={p.name} size="xs" />
                {p.name}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem disabled={!isOpen(lead) || !lead.assigneeId} onSelect={() => actions.contact(lead)}>
        <Check aria-hidden />
        Mark as replied
      </ContextMenuItem>
      {__USE_MOCKS__ ? (
        <ContextMenuItem disabled={isClosed(lead)} onSelect={() => actions.setStatus(lead, "LOST")}>
          Didn’t book
        </ContextMenuItem>
      ) : null}
    </>
  );
}

/** Call, message and hand over: shown when the row is hovered or has focus, in the trailing cell so they never sit over the name. */
function QuickActions({ lead, actions, lk }: { lead: InboxLead; actions: Actions; lk: Lookups }) {
  const btn =
    "grid size-8 place-items-center rounded-full bg-card text-foreground ring-1 ring-border outline-none transition-[background-color,scale] hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.96] [&_svg]:size-3.5";
  return (
    <div className="pointer-events-none flex items-center gap-1 opacity-0 max-md:hidden transition-opacity duration-(--duration-fast) group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100">
      <a href={tel(lead.phone)} className={btn} aria-label={`Call ${lead.customerName}`} onClick={(e) => e.stopPropagation()}>
        <Phone aria-hidden />
      </a>
      {__USE_MOCKS__ ? (
        <>
          <button type="button" className={btn} aria-label={`Message ${lead.customerName}`} onClick={() => actions.open(lead)}>
            <MessageSquareText aria-hidden />
          </button>
          <OwnerPicker
            value={lead.assigneeId}
            lk={lk}
            label="Give to"
            onChange={(id) => actions.assign(lead, id)}
            trigger={
              <button type="button" className={btn} aria-label={`Give ${lead.customerName} to someone`} onClick={(e) => e.stopPropagation()}>
                <UserRoundPlus aria-hidden />
              </button>
            }
          />
        </>
      ) : null}
    </div>
  );
}

const h = columnHelper<InboxLead>();
/** Only the three most overdue leads get the solid lime chip; other late leads read quieter. */
function makeColumns(lk: Lookups, showCity: boolean, actions: Actions, urgent: ReadonlySet<string>) {
  return [
    h.accessor("customerName", {
      id: "lead",
      header: "Person",
      meta: { label: "Person", width: "24%", exportValue: (l) => l.customerName },
      sortFn: "text",
      enableHiding: false,
      cell: (c) => {
        const l = c.row.original;
        return (
          <div className="flex min-w-0 items-center gap-2">
            <NameHoverCard
              name={l.customerName}
              subtitle={`${l.serviceName} in ${l.cityName}`}
              facts={[
                { label: "Phone", value: l.phone },
                { label: "Email", value: l.email ?? "Not given" },
                { label: "Asked", value: formatWhen(l.createdAt, Date.now()) },
                { label: "Found us", value: CHANNEL[l.source.channel] },
              ]}
            >
              <div className="min-w-0 flex-1">
                <TextCell strong primary={c.getValue()} secondary={showCity ? `${l.serviceName} · ${l.cityName}` : l.serviceName} leading={<PersonAvatar name={c.getValue()} size="md" />} />
              </div>
            </NameHoverCard>
          </div>
        );
      },
    }),
    ...(showCity
      ? [
          h.accessor("cityName", {
            id: "city",
            header: "City",
            meta: { label: "City", width: "10%", priority: 4 },
            sortFn: "text",
            cell: (c) => <span className="text-sm">{c.getValue()}</span>,
          }),
        ]
      : []),
    h.accessor((l) => CHANNEL[l.source.channel], {
      id: "source",
      header: "Found us",
      meta: { label: "Found us through", width: "15%", priority: 3 },
      sortFn: "text",
      cell: (c) => <TextCell primary={c.getValue()} secondary={c.row.original.source.campaign} />,
    }),
    h.accessor((l) => l.assigneeName ?? "", {
      id: "owner",
      header: "Looked after by",
      meta: { label: "Looked after by", width: "11rem", priority: 2 },
      sortFn: "text",
      cell: (c) =>
        __USE_MOCKS__ ? (
          <OwnerPicker value={c.row.original.assigneeId} lk={lk} label="Looked after by" onChange={(id) => actions.assign(c.row.original, id)} />
        ) : (
          <PersonCell name={c.row.original.assigneeName} />
        ),
    }),
    h.accessor("status", {
      header: "Status",
      meta: { label: "Status", width: "8.5rem", exportValue: (l) => LEAD_STATUS[l.status].label },
      sortFn: "text",
      cell: (c) =>
        __USE_MOCKS__ ? (
          <LeadStatusPicker status={c.getValue()} name={c.row.original.customerName} onChange={(s) => actions.setStatus(c.row.original, s)} />
        ) : (
          <LeadStatusLabel status={c.getValue()} />
        ),
    }),
    h.accessor((l) => (isOpen(l) ? (dueMs(l) ?? 0) : Number.MAX_SAFE_INTEGER), {
      id: "reply",
      header: "Reply",
      meta: { label: "Reply", width: "9.5rem" },
      sortFn: "basic",
      cell: (c) => <FirstReply lead={c.row.original} urgent={urgent.has(c.row.original.id)} />,
    }),
    h.accessor("createdAt", {
      header: "Asked",
      meta: { label: "Asked", width: "10rem", priority: 2, exportValue: (l) => formatDateTime(l.createdAt) },
      sortFn: "text",
      cell: (c) => <DateCell iso={c.getValue()} withTime />,
    }),
    h.display({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { width: "9.5rem", align: "right" },
      enableSorting: false,
      enableHiding: false,
      cell: (c) => (
        <div className="flex items-center justify-end gap-1">
          <QuickActions lead={c.row.original} actions={actions} lk={lk} />
          <LeadMenu lead={c.row.original} actions={actions} />
        </div>
      ),
    }),
  ];
}

function AddLeadSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { persona } = useSession();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const form = useForm<z.input<typeof AddLeadForm>, unknown, AddLeadForm>({
    resolver: zodResolver(AddLeadForm),
    defaultValues: { name: "", phone: "", email: "", cityId: persona.cityId ?? "", serviceId: "", channel: "DIRECT" },
  });
  const { errors } = form.formState;
  const create = useMutation({
    mutationFn: api.leads.create,
    onSuccess: (lead) => {
      toast.success(`Added ${lead.customerName}`, {
        description: lead.assigneeId ? `Routed to ${lk.person(lead.assigneeId)}. First reply due in 15 min.` : "No one is free in that city. Assign it now.",
      });
      form.reset();
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => Promise.all(["leads", "dashboard", "notifications"].map((k) => queryClient.invalidateQueries({ queryKey: [persona.id, k] }))),
  });

  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Add an inquiry"
      description="For someone who called or walked in. We’ll pass it to a teammate in their city right away."
      submitLabel="Add inquiry"
      pending={create.isPending}
      onSubmit={form.handleSubmit((v) => create.mutate(v))}
    >
      <FieldGroup>
        <Field data-invalid={Boolean(errors.name)}>
          <FieldLabel htmlFor="lead-name">Customer name</FieldLabel>
          <Input id="lead-name" autoComplete="name" aria-invalid={Boolean(errors.name)} {...form.register("name")} />
          <FieldError errors={[errors.name]} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.phone)}>
            <FieldLabel htmlFor="lead-phone">Phone</FieldLabel>
            <Input id="lead-phone" type="tel" inputMode="tel" autoComplete="tel" aria-invalid={Boolean(errors.phone)} {...form.register("phone")} />
            <FieldError errors={[errors.phone]} />
          </Field>
          <Field data-invalid={Boolean(errors.email)}>
            <FieldLabel htmlFor="lead-email">Email (optional)</FieldLabel>
            <Input id="lead-email" type="email" autoComplete="email" spellCheck={false} aria-invalid={Boolean(errors.email)} {...form.register("email")} />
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
        <SelectField
          control={form.control}
          name="serviceId"
          label="Type of cleaning"
          placeholder="Choose a service"
          error={errors.serviceId}
          options={lk.services.map((s) => ({ value: s.id, label: s.name }))}
        />
        <SelectField
          control={form.control}
          name="channel"
          label="How they found us"
          placeholder="Choose one"
          error={errors.channel}
          options={Object.entries(CHANNEL).map(([value, label]) => ({ value, label }))}
        />
      </FieldGroup>
    </FormSheet>
  );
}

function LeadsTable({ leads }: { leads: InboxLead[] }) {
  const { persona, cityScope } = useSession();
  const lk = useLookups();
  const now = useNow();
  const url = useTableUrlState({ defaultSort: SORT });
  const owner = url.filter("owner");
  const { status: statusMutation, assign, contact } = useLeadMutations();

  const { setOpen } = url;
  const { mutate: mutateStatus } = statusMutation;
  const { mutate: mutateAssign } = assign;
  const { mutate: mutateContact } = contact;
  const actions: Actions = useMemo(
    () => ({
      open: (l) => setOpen(l.id),
      contact: (lead) => mutateContact({ lead }),
      setStatus: (lead, status) => mutateStatus({ lead, status }),
      assign: (lead, assigneeId) => mutateAssign({ leads: [lead], assigneeId }),
    }),
    [setOpen, mutateContact, mutateStatus, mutateAssign],
  );
  const showCity = cityScope === null;
  // A string key so the memo only rebuilds when the top three actually change.
  const urgentKey = leads
    .filter((l) => isOpen(l) && (dueMs(l) ?? now) < now)
    .sort((a, b) => (dueMs(a) ?? 0) - (dueMs(b) ?? 0))
    .slice(0, 3)
    .map((l) => l.id)
    .join(",");
  const columns = useMemo(() => makeColumns(lk, showCity, actions, new Set(urgentKey.split(","))), [lk, showCity, actions, urgentKey]);

  const searched = useMemo(
    () =>
      leads.filter(
        (l) =>
          matches(url.q, l.customerName, l.phone, l.email, l.serviceName, l.cityName, l.source.campaign) &&
          (owner === null || (owner === "none" ? l.assigneeId === null : l.assigneeId === owner)),
      ),
    [leads, url.q, owner],
  );
  const segments = (["all", "new", "risk", "overdue", "closed"] as const).map((value) => ({
    value,
    label: { all: "All", new: "New", risk: "Reply soon", overdue: "Waiting too long", closed: "Done" }[value],
    count: searched.filter((l) => inSegment(l, value, now)).length,
  }));
  const rows = useMemo(() => searched.filter((l) => inSegment(l, url.segment, now)), [searched, url.segment, now]);
  const openLead = leads.find((l) => l.id === url.open);
  useArrivalToasts(leads, url.setOpen);
  const people = lk.people.filter((p) => leads.some((l) => l.assigneeId === p.id) || persona.cityId === null);

  function exportCsv() {
    downloadCsv(
      `leads-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Name", "Phone", "Email", "City", "Cleaning", "Found us through", "Ad", "Looked after by", "Status", "Asked"],
      rows.map((l) => [l.customerName, l.phone, l.email, l.cityName, l.serviceName, CHANNEL[l.source.channel], l.source.campaign, l.assigneeName ?? "No one yet", LEAD_STATUS[l.status].label, formatDateTime(l.createdAt)]),
    );
    toast.success(`Downloaded ${rows.length} inquiries`, { description: "Only the ones shown with your current search." });
  }

  return (
    <>
      <LeadsHeader leads={leads} onExport={exportCsv} />
      <DataTable
        caption="Inquiries"
        noun="inquiries"
        columns={columns}
        data={rows}
        getRowId={(l) => l.id}
        sorting={url.sorting}
        onSortingChange={url.onSortingChange}
        pagination={url.pagination}
        onPaginationChange={url.onPaginationChange}
        isFiltered={Boolean(url.q || owner || url.segment !== "all")}
        onClearFilters={url.clearFilters}
        onRowClick={(l) => url.setOpen(l.id)}
        activeRowId={url.open}
        rowMenu={(l) => <LeadContextMenu lead={l} actions={actions} lk={lk} />}
        panelKey={url.segment}
        panelOrder={segments.map((s) => s.value)}
        segments={<SegmentTabs label="Show inquiries" noun={["inquiry", "inquiries"]} segments={segments} value={url.segment} onChange={url.setSegment} />}
        filters={
          <>
            <SavedViews
              id="leads"
              builtIn={[
                { id: "all", label: "Everything", search: "" },
                { id: "mine-late", label: "My late inquiries", search: `owner=${persona.id}&seg=overdue` },
                { id: "late", label: "Everyone waiting too long", search: "seg=overdue" },
                { id: "nobody", label: "Nobody looking after them", search: "owner=none" },
              ]}
            />
            <SearchInput value={url.q} onChange={url.setQ} placeholder="Search by name or phone…" />
            <FilterSelect
              label="Looked after by"
              value={owner}
              onChange={(v) => url.setFilter("owner", v)}
              anyLabel="Anyone"
              options={[{ value: "none", label: "No one yet" }, ...people.map((p) => ({ value: p.id, label: p.name }))]}
            />
          </>
        }
        bulkActions={__USE_MOCKS__ ? (selected, clear) => (
          <DropdownMenu>
            <DropdownMenuTrigger className={bulkButtonClass} disabled={assign.isPending}>
              <UserRoundPlus aria-hidden />
              Give to…
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="top" sideOffset={10} className="max-h-72 w-60">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Assign {selected.length} to</DropdownMenuLabel>
              {lk.people.map((p) => (
                <DropdownMenuItem key={p.id} onSelect={() => assign.mutate({ leads: selected, assigneeId: p.id }, { onSuccess: clear })}>
                  <PersonAvatar name={p.name} size="xs" />
                  {p.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : undefined}
        renderCard={(l, menu) => (
          <div
            role="button"
            tabIndex={0}
            onClick={() => url.setOpen(l.id)}
            onKeyDown={(e) => e.key === "Enter" && url.setOpen(l.id)}
            className="flex flex-col gap-3 rounded-xl border border-border p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <div className="flex items-start gap-3">
              <PersonAvatar name={l.customerName} size="lg" />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate font-medium">{l.customerName}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {l.serviceName}, {l.cityName}
                </span>
              </div>
              {menu}
            </div>
            <div className="flex items-center justify-between gap-3">
              <PersonCell name={l.assigneeName} />
              {isOpen(l) ? <FirstReply lead={l} /> : <LeadStatusLabel status={l.status} />}
            </div>
          </div>
        )}
      />
      {url.open ? <LeadDetail leadId={url.open} row={openLead} list={rows} onOpen={(id) => url.setOpen(id)} onClose={() => url.setOpen(null)} /> : null}
    </>
  );
}

const SORT = { id: "createdAt", desc: true };

/** Says so when a new inquiry lands while the list is open. */
function useArrivalToasts(leads: InboxLead[], open: (id: string) => void) {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const known = seen.current;
    seen.current = new Set(leads.map((l) => l.id));
    if (!known) return;
    for (const l of leads.filter((x) => !known.has(x.id) && Date.now() - Date.parse(x.createdAt) < 2 * 60_000).slice(0, 3)) {
      toast(`New inquiry from ${l.customerName}`, {
        description: l.assigneeName ? `Given to ${l.assigneeName}` : "Nobody is looking after it yet",
        action: { label: "Open", onClick: () => open(l.id) },
      });
    }
  }, [leads, open]);
}

function LeadsHeader({ leads, onExport }: { leads?: InboxLead[]; onExport?: () => void }) {
  const now = useNow();
  // ?new=1 (from ⌘K "Add an inquiry" or an empty state) opens the form straight away.
  const [adding, setAdding] = useNewParam();
  const overdue = leads?.filter((l) => isOpen(l) && (dueMs(l) ?? now) < now).length ?? 0;
  const open = leads?.filter(isOpen).length ?? 0;
  return (
    <>
      <PageHeader
        title="Inquiries"
        description={
          leads
            ? overdue > 0
              ? `${open} people are waiting for a reply, and ${overdue} are past the reply time. Reply to them first.`
              : `${open} people are waiting for a reply. Nobody is past the reply time.`
            : "Enquiries from ads, the website and the phone, with who owns each and when they need a reply."
        }
        actions={
          <>
            <Button variant="outline" onClick={onExport} disabled={!onExport || leads?.length === 0}>
              <Download aria-hidden />
              Download list
            </Button>
            <Button variant="outline" asChild>
              <a href={BOOKING_PATH} target="_blank" rel="noreferrer">
                <ExternalLink aria-hidden />
                Booking form
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </Button>
            {__USE_MOCKS__ ? (
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                Add inquiry
              </Button>
            ) : null}
          </>
        }
      />
      {__USE_MOCKS__ ? <AddLeadSheet open={adding} onOpenChange={setAdding} /> : null}
    </>
  );
}

function LeadsScreen() {
  const scope = useScope();
  const query = useQuery(queries.leads(scope));
  return (
    <QueryView
      query={query}
      what="your inquiries"
      isEmpty={(d) => d.items.length === 0}
      loading={
        <>
          <LeadsHeader />
          <TableSkeleton label="Loading inquiries" />
        </>
      }
      empty={
        <>
          <LeadsHeader leads={[]} />
          <EmptyState
            icon={Inbox}
            title="No inquiries yet"
            description="When someone asks about a cleaning, online or by phone, they show up here for your team to reply."
            action={
              __USE_MOCKS__ ? (
                <LinkButton to="/leads?new=1" variant="default">
                  Add an inquiry
                </LinkButton>
              ) : (
                <Button asChild>
                  <a href={BOOKING_PATH} target="_blank" rel="noreferrer">
                    Open the booking form
                  </a>
                </Button>
              )
            }
          />
        </>
      }
      wrap={(node) => (
        <>
          <LeadsHeader />
          {node}
        </>
      )}
    >
      {({ items, total }) => (
        <>
          <LeadsTable leads={items} />
          {total > items.length ? <p className="px-1 text-xs text-muted-foreground">Showing the newest {items.length} of {total} inquiries.</p> : null}
        </>
      )}
    </QueryView>
  );
}

export default function LeadsRoute() {
  return (
    <RouteGate routeId="leads">
      <LeadsScreen />
    </RouteGate>
  );
}

