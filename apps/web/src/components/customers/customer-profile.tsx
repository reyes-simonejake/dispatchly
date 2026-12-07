import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Inbox, Mail, NotebookPen, Phone, Plus, ReceiptText, X } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { toast } from "sonner";
import { z } from "zod";
import { api } from "@/api";
import { queries } from "@/api/queries";
import type { Customer } from "@/api/types";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { DetailList, DetailSection, DetailSheet, QuickAction, RecordNav } from "@/components/detail-sheet";
import { INVOICE_STATUS, JOB_STATUS, LEAD_STATUS } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { formatDay, formatMoney, formatWhen } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";
import { invalidate, patchLists, replaceById, undoToast } from "@/lib/optimistic";
import { useScope, useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

const SUGGESTED = ["Has a dog", "Keys with a neighbour", "Prefers mornings", "Pays in cash", "Ask before moving things"];

function useCustomerMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const key = [persona.id, "customers"];
  const settle = () => invalidate(queryClient, persona.id, "customers");
  const tags = useMutation({
    mutationFn: ({ customer, tags }: { customer: Customer; tags: string[]; removed?: string }) => api.customers.setTags(customer.id, tags),
    onMutate: async ({ customer, tags }) => ({ rollback: await patchLists<Customer>(queryClient, key, replaceById<Customer>(customer.id, { tags })) }),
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
    mutationFn: ({ customer, body }: { customer: Customer; body: string }) => api.customers.addNote(customer.id, body),
    onMutate: async ({ customer, body }) => ({
      rollback: await patchLists<Customer>(queryClient, key, (rows) =>
        rows.map((c) => (c.id === customer.id ? { ...c, notes: [...(c.notes ?? []), { id: `local-${Date.now()}`, body, at: new Date().toISOString(), by: persona.name }] } : c)),
      ),
    }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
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
              className="grid size-5 place-items-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-3"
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
              className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-muted-foreground/50 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:border-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-3.5"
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
            <button key={s} type="button" onClick={() => add(s)} className="h-6 rounded-full bg-muted px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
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

type Kind = "all" | "job" | "bill" | "inquiry" | "note";
interface Item {
  id: string;
  kind: Exclude<Kind, "all">;
  at: string;
  title: string;
  detail: string;
  href?: string;
}
const ICON = { job: ClipboardList, bill: ReceiptText, inquiry: Inbox, note: NotebookPen } as const;

/** Jobs, bills, inquiries and notes for one customer, newest first, in one list. */
function Timeline({ customer, lk }: { customer: Customer; lk: Lookups }) {
  const scope = useScope();
  const now = useNow();
  const [kind, setKind] = useState<Kind>("all");
  const jobs = useQuery(queries.jobs(scope));
  const invoices = useQuery(queries.invoices(scope));
  const leads = useQuery(queries.leads(scope));
  const same = (name: string) => name === customer.name;
  const items: Item[] = [
    ...(jobs.data ?? []).filter((j) => same(j.customerName)).map((j) => ({ id: j.id, kind: "job" as const, at: j.startsAt, title: `${lk.service(j.serviceId)} · ${JOB_STATUS[j.status].label}`, detail: `${j.reference} with ${lk.person(j.assigneeId) ?? "someone"}`, href: `/jobs?open=${j.id}` })),
    ...(invoices.data ?? []).filter((i) => same(i.customerName)).map((i) => ({ id: i.id, kind: "bill" as const, at: i.issuedAt, title: `Bill ${i.number} · ${INVOICE_STATUS[i.status].label}`, detail: formatMoney(i.totalMinor), href: `/invoices?open=${i.id}` })),
    ...(leads.data ?? []).filter((l) => same(l.customerName)).map((l) => ({ id: l.id, kind: "inquiry" as const, at: l.createdAt, title: `Asked about a ${lk.service(l.serviceId).toLowerCase()}`, detail: LEAD_STATUS[l.status].label, href: `/leads?open=${l.id}` })),
    ...(customer.notes ?? []).map((n) => ({ id: n.id, kind: "note" as const, at: n.at, title: n.body, detail: `Note by ${n.by}` })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const shown = kind === "all" ? items : items.filter((i) => i.kind === kind);
  const count = (k: Kind) => (k === "all" ? items.length : items.filter((i) => i.kind === k).length);
  const loading = jobs.isPending || invoices.isPending || leads.isPending;
  return (
    <div className="grid gap-4">
      <SegmentTabs
        label="Show in history"
        value={kind}
        onChange={(v) => setKind(v as Kind)}
        segments={(["all", "job", "bill", "note"] as const).map((k) => ({ value: k, label: { all: "All", job: "Jobs", bill: "Bills", note: "Notes" }[k], count: count(k) }))}
      />
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading their history…</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{kind === "note" ? "No notes yet. Add one above." : "Nothing here yet."}</p>
      ) : (
        <ol className="grid">
          {shown.slice(0, 20).map((i, n) => {
            const Icon = ICON[i.kind];
            const body = (
              <>
                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-card ring-1 ring-border [&_svg]:size-3.5">
                  <Icon />
                </span>
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className={cn("text-sm", i.kind === "note" ? "break-words" : "truncate")}>{i.title}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {i.detail} · {formatWhen(i.at, now, false)}
                  </span>
                </span>
              </>
            );
            return (
              <li key={`${i.kind}-${i.id}`} className={cn("relative", n < shown.length - 1 && "pb-1", i.id.startsWith("local-") && "animate-in fade-in-0 slide-in-from-top-1 duration-300")}>
                {i.href ? (
                  <Link to={i.href} className="-mx-2 flex items-start gap-3 rounded-lg p-2 outline-none transition-colors hover:bg-card focus-visible:ring-3 focus-visible:ring-ring/50">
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
    </div>
  );
}

export function CustomerProfile({ customer, lk, list, onOpen, onClose }: { customer: Customer | undefined; lk: Lookups; list: Customer[]; onOpen: (id: string) => void; onClose: () => void }) {
  if (!customer) return null;
  const index = list.findIndex((c) => c.id === customer.id);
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
      <div className="grid grid-cols-2 gap-2">
        {[
          { label: "Total spent", value: formatMoney(customer.lifetimeValueMinor) },
          { label: "Jobs", value: String(customer.jobsCount) },
        ].map((t) => (
          <div key={t.label} className="surface-tile grid gap-2 p-4">
            <span className="text-xs text-muted-foreground">{t.label}</span>
            <span className="text-xl nums">{t.value}</span>
          </div>
        ))}
      </div>
      <DetailSection title="Labels">
        <Tags customer={customer} />
      </DetailSection>
      <DetailSection title="Notes">
        <AddNote key={customer.id} customer={customer} />
      </DetailSection>
      <DetailSection title="History">
        <Timeline customer={customer} lk={lk} />
      </DetailSection>
      <DetailSection title="Contact">
        <DetailList
          items={[
            { label: "Phone", value: customer.phone },
            { label: "Email", value: customer.email ?? <span className="text-muted-foreground">Not given</span> },
            { label: "Last job", value: customer.lastJobAt ? formatDay(customer.lastJobAt) : "No jobs yet" },
          ]}
        />
      </DetailSection>
    </DetailSheet>
  );
}
