import type { Customer, CustomerDetail, FirstTouch, TimelineItem, TimelineKind } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, ClipboardList, FileText, Inbox, type LucideIcon, Mail, Merge, NotebookPen, Phone, Plus, ReceiptText, X } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { toast } from "sonner";
import { z } from "zod";
import { api } from "@/api";
import { ApiError, isForbidden } from "@/api/client";
import { crm } from "@/api/crm";
import { queries } from "@/api/queries";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { DetailList, DetailSection, DetailSheet, QuickAction, RecordNav } from "@/components/detail-sheet";
import { EmptyState, ErrorState, LoadingState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { formatDay, formatDateTime, formatMoney, formatWhen } from "@/lib/format";
import { CHANNEL } from "@/lib/labels";
import type { Lookups } from "@/lib/lookups";
import { invalidate, patchLists, replaceById, undoToast } from "@/lib/optimistic";
import { useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { CustomerQuotes } from "@/components/quotes/customer-quotes";
import { MergeDialog } from "./merge-dialog";

const SUGGESTED = ["Has a dog", "Keys with a neighbour", "Prefers mornings", "Pays in cash", "Ask before moving things"];

function useCustomerMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const key = [persona.id, "customers"];
  const settle = () => invalidate(queryClient, persona.id, "customers");
  const tags = useMutation({
    mutationFn: ({ customer, tags }: { customer: Customer; tags: string[]; removed?: string }) => api.customers.setTags(customer.id, tags),
    onMutate: async ({ customer, tags }) => {
      const rollback = await patchLists<Customer>(queryClient, key, replaceById<Customer>(customer.id, { tags }));
      queryClient.setQueryData<CustomerDetail>([persona.id, "customers", "detail", customer.id], (old) => old && { ...old, tags });
      return { rollback };
    },
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (_c, { customer, tags: next, removed }) => {
      if (removed) undoToast(`Removed “${removed}”`, () => tags.mutate({ customer: { ...customer, tags: next }, tags: [...next, removed] }));
    },
    onSettled: settle,
  });
  const note = useMutation({
    mutationFn: ({ customer, body }: { customer: Customer; body: string }) => crm.customers.addNote(customer.id, body),
    onError: (e) => toast.error(e.message),
    onSuccess: () => toast.success("Note saved"),
    onSettled: settle,
  });
  return { tags, note };
}

/** Labels: click × to remove (with Undo), type and press Enter to add, or pick a suggestion. */
function Tags({ customer }: { customer: Customer }) {
  const { tags } = useCustomerMutations();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const current = customer.tags ?? [];
  const add = (label: string) => {
    const t = label.trim().slice(0, 24);
    if (!t || current.some((x) => x.toLowerCase() === t.toLowerCase())) return;
    tags.mutate({ customer, tags: [...current, t] });
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add(draft);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setAdding(false);
      setDraft("");
    }
  };
  return (
    <div className="grid gap-3">
      <ul className="flex flex-wrap items-center gap-1.5" aria-label="Labels">
        {current.map((t) => (
          <li key={t} className="inline-flex h-7 items-center gap-1 rounded-full bg-card pr-1 pl-3 text-xs ring-1 ring-border animate-in fade-in-0 zoom-in-95 duration-200">
            {t}
            <button
              type="button"
              aria-label={`Remove ${t}`}
              onClick={() => tags.mutate({ customer, tags: current.filter((x) => x !== t), removed: t })}
              className="relative grid size-5 place-items-center rounded-full pointer-coarse:after:absolute pointer-coarse:after:-inset-3 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-3"
            >
              <X aria-hidden />
            </button>
          </li>
        ))}
        <li>
          {adding ? (
            <input
              autoFocus
              aria-label="New label"
              value={draft}
              maxLength={24}
              placeholder="Type, then Enter"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              onBlur={() => (draft ? add(draft) : setAdding(false))}
              className="h-7 w-40 rounded-full border border-border bg-card px-3 text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="inline-flex h-7 items-center gap-1 rounded-full border pointer-coarse:h-11 border-dashed border-muted-foreground/50 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:border-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-3.5"
            >
              <Plus aria-hidden />
              Add label
            </button>
          )}
        </li>
      </ul>
      {current.length === 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Ideas:</span>
          {SUGGESTED.map((s) => (
            <button key={s} type="button" onClick={() => add(s)} className="h-6 rounded-full bg-muted px-2.5 pointer-coarse:h-11 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
              {s}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const NoteForm = z.object({ body: z.string().trim().min(1, "Write a note first.").max(1000, "Keep it under 1000 letters.") });
type NoteForm = z.infer<typeof NoteForm>;

function AddNote({ customer }: { customer: Customer }) {
  const { note } = useCustomerMutations();
  const form = useForm<NoteForm>({ resolver: zodResolver(NoteForm), defaultValues: { body: "" } });
  const save = form.handleSubmit(({ body }) => note.mutate({ customer, body }, { onSuccess: () => form.reset({ body: "" }) }));
  return (
    <form onSubmit={save} noValidate className="grid gap-2">
      <Field data-invalid={Boolean(form.formState.errors.body)}>
        <FieldLabel htmlFor={`note-${customer.id}`} className="sr-only">
          Add a note about {customer.name}
        </FieldLabel>
        <Textarea id={`note-${customer.id}`} rows={2} placeholder="Add a note for the team, like where the key is…" onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && void save()} {...form.register("body")} />
        <FieldError errors={[form.formState.errors.body]} />
      </Field>
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">⌘ Enter to save</span>
        <Button type="submit" size="sm" variant="outline" disabled={note.isPending} className="active:scale-[0.98]">
          <NotebookPen aria-hidden />
          Save note
        </Button>
      </div>
    </form>
  );
}

const KIND: Record<TimelineKind, { icon: LucideIcon; group: Group }> = {
  LEAD_RECEIVED: { icon: Inbox, group: "inquiry" },
  LEAD_EVENT: { icon: Inbox, group: "inquiry" },
  QUOTE: { icon: FileText, group: "bill" },
  BOOKING: { icon: CalendarCheck, group: "job" },
  JOB: { icon: ClipboardList, group: "job" },
  INVOICE: { icon: ReceiptText, group: "bill" },
  NOTE: { icon: NotebookPen, group: "note" },
  MERGE: { icon: Merge, group: "note" },
};
type Group = "inquiry" | "job" | "bill" | "note";
const GROUPS = { all: "All", inquiry: "Inquiries", job: "Jobs", bill: "Bills", note: "Notes" } as const;
const SCREEN: Partial<Record<NonNullable<TimelineItem["ref"]>["type"], string>> = { lead: "/leads", job: "/jobs", invoice: "/invoices" };
const PAGE = 20;
/** The API words these "Lead ..."; every screen here says "inquiry". */
const inquiryWording = (title: string) => title.replace(/^Lead\b/, "Inquiry");

/** Inquiries, jobs, bills and notes for one customer, newest first, in one list. */
function Timeline({ customerId }: { customerId: string }) {
  const { persona } = useSession();
  const now = useNow();
  const [group, setGroup] = useState<keyof typeof GROUPS>("all");
  const [shownCount, setShownCount] = useState(PAGE);
  const query = useQuery(queries.timeline(persona.id, customerId));
  if (query.isPending) return <LoadingState rows={3} label="Loading their history" />;
  if (query.isError) return <ErrorState error={query.error} what="their history" onRetry={() => void query.refetch()} />;
  const items = query.data.items;
  const shown = group === "all" ? items : items.filter((i) => KIND[i.kind].group === group);
  // Job and bill screens are only linked where the app has them.
  const href = (i: TimelineItem) => (i.ref && SCREEN[i.ref.type] && (__USE_MOCKS__ || i.ref.type === "lead") ? `${SCREEN[i.ref.type]}?open=${i.ref.id}` : null);
  return (
    <div className="grid min-w-0 gap-4">
      <SegmentTabs
        label="Show in history"
        noun={["entry", "entries"]}
        value={group}
        onChange={(v) => {
          setGroup(v as keyof typeof GROUPS);
          setShownCount(PAGE);
        }}
        segments={(Object.keys(GROUPS) as Array<keyof typeof GROUPS>).map((k) => ({ value: k, label: GROUPS[k], count: k === "all" ? items.length : items.filter((i) => KIND[i.kind].group === k).length }))}
      />
      {shown.length === 0 ? (
        <EmptyState
          size="compact"
          icon={group === "note" ? NotebookPen : ClipboardList}
          title={group === "note" ? "No notes yet" : "Nothing here yet"}
          description={group === "note" ? "Add one above, like where the key is." : "Inquiries, jobs and bills show up here as they happen."}
        />
      ) : (
        <ol className="grid">
          {shown.slice(0, shownCount).map((i) => {
            const Icon = KIND[i.kind].icon;
            const to = href(i);
            const body = (
              <>
                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-card ring-1 ring-border [&_svg]:size-3.5">
                  <Icon />
                </span>
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-sm break-words">{inquiryWording(i.title)}</span>
                  {i.text ? <span className="line-clamp-3 text-xs break-words text-muted-foreground [overflow-wrap:anywhere]">{i.text}</span> : null}
                  <span className="text-xs text-muted-foreground">
                    {formatWhen(i.at, now, false)}
                    {i.by ? ` · ${i.by}` : ""}
                  </span>
                </span>
              </>
            );
            return (
              <li key={i.id} className="min-w-0">
                {to ? (
                  <Link to={to} className="-mx-2 flex items-start gap-3 rounded-lg p-2 outline-none transition-colors hover:bg-card focus-visible:ring-3 focus-visible:ring-ring/50">
                    {body}
                  </Link>
                ) : (
                  <div className="-mx-2 flex items-start gap-3 p-2">{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {shown.length > shownCount ? (
        <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => setShownCount((n) => n + PAGE)}>
          Show older ({shown.length - shownCount})
        </Button>
      ) : null}
    </div>
  );
}

/** The marketing source of their first inquiry. Written once; nobody can edit it. */
function FirstTouchList({ touch }: { touch: FirstTouch }) {
  return (
    <DetailList
      items={[
        { label: "Found us through", value: touch.channel ? CHANNEL[touch.channel] : "Not recorded" },
        ...(touch.utmCampaign ? [{ label: "Ad campaign", value: touch.utmCampaign }] : []),
        ...(touch.utmSource ? [{ label: "Source", value: [touch.utmSource, touch.utmMedium].filter(Boolean).join(" / ") }] : []),
        ...(touch.landingPage ? [{ label: "First page seen", value: touch.landingPage }] : []),
        { label: "First seen", value: formatDateTime(touch.at) },
      ]}
    />
  );
}

export function CustomerProfile({
  customerId,
  row,
  lk,
  list,
  all,
  duplicates,
  onOpen,
  onClose,
}: {
  customerId: string;
  row: Customer | undefined;
  lk: Lookups;
  list: Customer[];
  all: Customer[];
  duplicates: string[];
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { persona } = useSession();
  const [merging, setMerging] = useState(false);
  const query = useQuery(queries.customer(persona.id, customerId));
  const detail: CustomerDetail | undefined = query.data;
  const customer: Customer | undefined = detail ?? row;
  const missing = query.isError && (isForbidden(query.error) || (query.error instanceof ApiError && query.error.status === 404));
  const isManager = persona.role === "ADMIN" || persona.role === "CITY_MANAGER";

  if (!customer) {
    return (
      <DetailSheet open onOpenChange={(o) => !o && onClose()} title="Customer" subtitle={query.isPending ? "Loading…" : "Not available"}>
        {query.isPending ? (
          <LoadingState rows={4} label="Loading the customer" />
        ) : missing ? (
          <EmptyState size="panel" icon={Inbox} title="You can’t open this customer" description="They may belong to another city, or their record was merged into another one." action={<Button variant="outline" onClick={onClose}>Back to the list</Button>} />
        ) : (
          <ErrorState error={query.error} what="this customer" onRetry={() => void query.refetch()} />
        )}
      </DetailSheet>
    );
  }

  const index = list.findIndex((c) => c.id === customer.id);
  // Cleaners can't see money, so the API sends 0: say so instead of showing a wrong total.
  const money = persona.role === "STAFF" ? "Hidden for your role" : formatMoney(customer.lifetimeValueMinor);
  return (
    <DetailSheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={customer.name}
      subtitle={`Customer in ${lk.city(customer.cityId)} since ${formatDay(customer.createdAt)}`}
      avatarName={customer.name}
      nav={
        <RecordNav
          index={index}
          count={list.length}
          noun="customer"
          onStep={(d) => {
            const next = list[index + d];
            if (next) onOpen(next.id);
          }}
        />
      }
      quickActions={
        <>
          <QuickAction href={`tel:${customer.phone.replace(/\s/g, "")}`} label={`Call ${customer.name}`}>
            <Phone aria-hidden />
          </QuickAction>
          {customer.email ? (
            <QuickAction href={`mailto:${customer.email}`} label={`Email ${customer.name}`}>
              <Mail aria-hidden />
            </QuickAction>
          ) : null}
        </>
      }
    >
      {isManager && duplicates.length ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-2xl bg-primary p-4 text-primary-foreground">
          <p className="min-w-0 flex-1 basis-48 text-sm">Another record has the same phone number or email.</p>
          <Button size="sm" variant="secondary" onClick={() => setMerging(true)}>
            Review and merge
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        {[
          { label: "Total spent", value: money },
          { label: "Jobs", value: String(customer.jobsCount) },
        ].map((t) => (
          <div key={t.label} className="surface-tile grid min-w-0 content-start gap-2 p-4">
            <span className="text-xs text-muted-foreground">{t.label}</span>
            <span className={cn("break-words nums", t.value.startsWith("Hidden") ? "text-sm" : "text-xl")}>{t.value}</span>
          </div>
        ))}
      </div>
      {detail?.openLeadIds.length ? (
        <Button asChild variant="outline" size="sm" className="justify-self-start self-start">
          <Link to={`/leads?open=${detail.openLeadIds[0]}`}>
            <Inbox aria-hidden />
            {detail.openLeadIds.length === 1 ? "Open their inquiry" : `Open 1 of ${detail.openLeadIds.length} inquiries`}
          </Link>
        </Button>
      ) : null}
      <DetailSection title="Quotes">
        <CustomerQuotes key={customer.id} customer={customer} />
      </DetailSection>
      {__USE_MOCKS__ ? (
        <DetailSection title="Labels">
          <Tags customer={customer} />
        </DetailSection>
      ) : null}
      <DetailSection title="Notes">
        <AddNote key={customer.id} customer={customer} />
      </DetailSection>
      <DetailSection title="History">
        <Timeline key={customer.id} customerId={customer.id} />
      </DetailSection>
      <DetailSection title="Where they came from">
        {query.isPending ? (
          <LoadingState rows={2} label="Loading" />
        ) : query.isError ? (
          <ErrorState error={query.error} what="the full record" onRetry={() => void query.refetch()} />
        ) : detail?.firstTouch ? (
          <FirstTouchList touch={detail.firstTouch} />
        ) : (
          <p className="text-sm text-muted-foreground">Nothing was recorded. They were added by hand.</p>
        )}
      </DetailSection>
      <DetailSection title="Contact">
        <DetailList
          items={[
            { label: "Phone", value: customer.phone },
            { label: "Email", value: customer.email ?? <span className="text-muted-foreground">Not given</span> },
            { label: "Last job", value: customer.lastJobAt ? formatDay(customer.lastJobAt) : "No jobs yet" },
          ]}
        />
        {isManager ? (
          <Button variant="outline" size="sm" className="justify-self-start" onClick={() => setMerging(true)}>
            <Merge aria-hidden />
            Merge a duplicate
          </Button>
        ) : null}
      </DetailSection>
      {merging ? (
        <MergeDialog
          current={customer}
          customers={all}
          suggested={duplicates}
          onClose={() => setMerging(false)}
          onMerged={(id) => {
            setMerging(false);
            onOpen(id);
          }}
        />
      ) : null}
    </DetailSheet>
  );
}
