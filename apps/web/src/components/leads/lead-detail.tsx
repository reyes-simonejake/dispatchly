import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRightLeft, Check, Inbox, Mail, MessageSquareText, Pencil, Phone, Send, UserRound } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { Lead, LeadEvent } from "@/api/types";
import { PersonAvatar } from "@/components/common/person-avatar";
import { DetailList, DetailSection, DetailSheet, QuickAction, RecordNav } from "@/components/detail-sheet";
import { LEAD_STATUS, LeadStatusLabel, SlaStatus } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, formatWhen } from "@/lib/format";
import { CHANNEL } from "@/lib/labels";
import type { Lookups } from "@/lib/lookups";
import { useNow } from "@/lib/use-now";
import { useStoredState } from "@/lib/use-stored-state";
import { cn } from "@/lib/utils";
import { OwnerPicker } from "./owner-picker";
import { useLeadMutations } from "./use-lead-mutations";

const isOpen = (l: Lead) => l.status === "NEW" || l.status === "ASSIGNED";

const DEFAULT_TEMPLATES = [
  { id: "t1", label: "Thanks for asking", body: "Hi {first}, thanks for asking about a {service}. When would suit you? We have openings this week." },
  { id: "t2", label: "Missed your call", body: "Hi {first}, I tried calling you about your cleaning. When is a good time to talk?" },
  { id: "t3", label: "Send a price", body: "Hi {first}, I can send you a price for the {service} today. How many rooms is your home?" },
];
type Template = (typeof DEFAULT_TEMPLATES)[number];
const fill = (t: string, lead: Lead, lk: Lookups) => t.replaceAll("{first}", lead.customerName.split(" ")[0] ?? "").replaceAll("{service}", lk.service(lead.serviceId).toLowerCase());

const Message = z.object({ message: z.string().trim().min(1, "Write a message first.").max(1000, "Keep it under 1000 letters.") });
type Message = z.infer<typeof Message>;

/** Quick reply: pick a ready-made message (or edit the list), tweak it, send. */
const SEND_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

function Composer({ lead, lk, editing }: { lead: Lead; lk: Lookups; editing: boolean }) {
  const { reply } = useLeadMutations();
  const [templates, setTemplates] = useStoredState<Template[]>("dispatchly.reply-templates", DEFAULT_TEMPLATES);
  const [sent, setSent] = useState(false);
  const form = useForm<Message>({ resolver: zodResolver(Message), defaultValues: { message: "" } });
  const { errors } = form.formState;
  const send = form.handleSubmit(({ message }) =>
    reply.mutate(
      { lead, message },
      {
        onSuccess: () => {
          form.reset({ message: "" });
          setSent(true);
          window.setTimeout(() => setSent(false), 1600);
        },
      },
    ),
  );
  if (editing) {
    return (
      <div className="grid gap-3">
        <p className="text-xs text-muted-foreground">Change the ready-made replies. {"{first}"} becomes their first name, {"{service}"} the cleaning they asked about.</p>
        {templates.map((t, i) => (
          <div key={t.id} className="grid gap-1.5">
            <Input aria-label={`Name of reply ${i + 1}`} value={t.label} onChange={(e) => setTemplates(templates.map((x) => (x.id === t.id ? { ...x, label: e.target.value } : x)))} className="h-8" />
            <Textarea aria-label={`Text of reply ${i + 1}`} value={t.body} rows={2} onChange={(e) => setTemplates(templates.map((x) => (x.id === t.id ? { ...x, body: e.target.value } : x)))} />
          </div>
        ))}
        <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => setTemplates(DEFAULT_TEMPLATES)}>
          Put back the originals
        </Button>
      </div>
    );
  }
  return (
    <form onSubmit={send} className="grid gap-3" noValidate>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Ready-made replies">
        {templates.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              form.setValue("message", fill(t.body, lead, lk), { shouldDirty: true });
              form.setFocus("message");
            }}
            className="inline-flex h-7 items-center rounded-full border border-border bg-card px-3 text-xs outline-none transition-[background-color,scale] hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.98]"
          >
            {t.label || "Untitled"}
          </button>
        ))}
      </div>
      <Field data-invalid={Boolean(errors.message)}>
        <FieldLabel htmlFor="reply-message" className="sr-only">
          Message to {lead.customerName}
        </FieldLabel>
        {/* One box: the text on top, the send hint and button along the bottom edge. */}
        <div className={cn("rounded-2xl bg-card ring-1 ring-border transition-shadow focus-within:ring-2 focus-within:ring-ring/60", errors.message && "ring-destructive/60")}>
          <Textarea
            id="reply-message"
            rows={3}
            placeholder={`Write to ${lead.customerName.split(" ")[0]}…`}
            aria-invalid={Boolean(errors.message)}
            onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && void send()}
            className="min-h-20 resize-none rounded-b-none border-0 bg-transparent px-4 pt-3.5 pb-1 shadow-none ring-0! focus-visible:ring-0!"
            {...form.register("message")}
          />
          <div className="flex items-center justify-between gap-3 px-3 pb-3 pl-4">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <KbdGroup>
                <Kbd>{SEND_KEY}</Kbd>
                <Kbd>↵</Kbd>
              </KbdGroup>
              to send
            </span>
            <Button type="submit" size="sm" disabled={reply.isPending} data-success={sent || undefined} className="min-w-24 rounded-full transition-[background-color,scale] active:scale-[0.98]">
              <span className="relative grid size-4 place-items-center [&_svg]:absolute [&_svg]:size-4 [&_svg]:transition-[opacity,scale] [&_svg]:duration-(--duration-base)">
                <Send aria-hidden className={cn(sent ? "scale-50 opacity-0" : "opacity-100")} />
                <Check aria-hidden className={cn(sent ? "opacity-100" : "scale-50 opacity-0")} />
              </span>
              {reply.isPending ? "Sending…" : sent ? "Sent" : "Send"}
            </Button>
          </div>
        </div>
        <FieldError errors={[errors.message]} />
      </Field>
    </form>
  );
}

/** Everything that happened, oldest first: built from the record, plus the logged events. */
function timeline(lead: Lead, lk: Lookups): LeadEvent[] {
  const logged = lead.events ?? [];
  const base: LeadEvent[] = [{ id: "created", kind: "NOTE", at: lead.createdAt, text: `Asked about a ${lk.service(lead.serviceId).toLowerCase()} through ${CHANNEL[lead.source.channel].toLowerCase()}`, by: null }];
  if (lead.assigneeId && !logged.some((e) => e.kind === "ASSIGNED")) base.push({ id: "routed", kind: "ASSIGNED", at: lead.createdAt, text: `Given to ${lk.person(lead.assigneeId)} automatically`, by: null });
  if (lead.firstReplyAt && !logged.some((e) => e.kind === "REPLIED" || e.kind === "STATUS")) base.push({ id: "first", kind: "REPLIED", at: lead.firstReplyAt, text: "First reply sent", by: lk.person(lead.assigneeId) });
  return [...base, ...logged].sort((a, b) => a.at.localeCompare(b.at));
}
const EVENT_ICON = { NOTE: Inbox, ASSIGNED: UserRound, REPLIED: MessageSquareText, STATUS: ArrowRightLeft } as const;

function Timeline({ lead, lk }: { lead: Lead; lk: Lookups }) {
  const now = useNow();
  const items = timeline(lead, lk);
  return (
    <ol className="grid gap-0" aria-label="What happened">
      {items.map((e, i) => {
        const Icon = EVENT_ICON[e.kind];
        const fresh = now - Date.parse(e.at) < 20_000 || e.id.startsWith("local-");
        return (
          <li key={e.id} className={cn("relative grid grid-cols-[1.75rem_1fr] gap-3 pb-4 last:pb-0", fresh && "animate-in fade-in-0 slide-in-from-top-1 duration-300")}>
            {i < items.length - 1 ? <span aria-hidden className="absolute top-7 bottom-0 left-[0.8125rem] w-px bg-border" /> : null}
            <span aria-hidden className={cn("grid size-7 place-items-center rounded-full [&_svg]:size-3.5", i === items.length - 1 ? "bg-ink text-ink-foreground" : "bg-card ring-1 ring-border")}>
              <Icon />
            </span>
            <div className="grid min-w-0 gap-0.5 pt-1">
              <p className="text-sm break-words">{e.text}</p>
              <p className="text-xs text-muted-foreground">
                {formatWhen(e.at, now)}
                {e.by ? ` · ${e.by}` : ""}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function LeadDetail({ lead, lk, list, onOpen, onClose }: { lead: Lead | undefined; lk: Lookups; list: Lead[]; onOpen: (id: string) => void; onClose: () => void }) {
  const { status, assign } = useLeadMutations();
  const [editingReplies, setEditingReplies] = useState(false);
  if (!lead) return null;
  const index = list.findIndex((l) => l.id === lead.id);
  const owner = lk.person(lead.assigneeId);
  return (
    <DetailSheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={lead.customerName}
      subtitle={`${lk.service(lead.serviceId)} in ${lk.city(lead.cityId)}`}
      avatarName={lead.customerName}
      nav={<RecordNav index={index} count={list.length} noun="inquiry" onStep={(d) => {
        const next = list[index + d];
        if (next) onOpen(next.id);
      }} />}
      status={isOpen(lead) ? <SlaStatus dueAt={lead.slaDueAt} /> : <LeadStatusLabel status={lead.status} />}
      quickActions={
        <>
          <QuickAction href={`tel:${lead.phone.replace(/\s/g, "")}`} label={`Call ${lead.customerName}`}>
            <Phone aria-hidden />
          </QuickAction>
          {lead.email ? (
            <QuickAction href={`mailto:${lead.email}`} label={`Email ${lead.customerName}`}>
              <Mail aria-hidden />
            </QuickAction>
          ) : null}
        </>
      }
      footer={
        isOpen(lead) ? (
          <>
            <Button variant="outline" onClick={() => status.mutate({ lead, status: "LOST" })}>
              Didn’t book
            </Button>
            <Button onClick={() => status.mutate({ lead, status: "CONTACTED" })}>Mark as replied</Button>
          </>
        ) : lead.status === "CONTACTED" || lead.status === "QUOTED" ? (
          <Button onClick={() => status.mutate({ lead, status: "BOOKED" })}>They booked</Button>
        ) : null
      }
    >
      <DetailSection
        title="Reply"
        action={
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditingReplies((v) => !v)} className="-mr-2 h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground">
            {editingReplies ? <Check aria-hidden /> : <Pencil aria-hidden />}
            {editingReplies ? "Done" : "Edit ready-made replies"}
          </Button>
        }
      >
        <Composer key={lead.id} lead={lead} lk={lk} editing={editingReplies} />
      </DetailSection>
      <DetailSection title="Looked after by">
        <div className="flex items-center gap-3">
          {owner ? <PersonAvatar name={owner} size="lg" /> : <span aria-hidden className="size-10 shrink-0 rounded-full border border-dashed border-muted-foreground/60" />}
          <div className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-sm font-medium">{owner ?? "No one yet"}</span>
            <span className="text-xs text-muted-foreground">{owner ? `In ${lk.city(lead.cityId)}` : "Nobody in this city was free."}</span>
          </div>
          <OwnerPicker
            value={lead.assigneeId}
            lk={lk}
            label="Give to"
            align="end"
            onChange={(id) => assign.mutate({ leads: [lead], assigneeId: id })}
            trigger={
              <Button variant="outline" size="sm">
                <ArrowRightLeft aria-hidden />
                {owner ? "Hand over" : "Give to…"}
              </Button>
            }
          />
        </div>
      </DetailSection>
      <DetailSection title="What happened">
        <Timeline lead={lead} lk={lk} />
      </DetailSection>
      <DetailSection title="Contact">
        <DetailList
          items={[
            { label: "Phone", value: lead.phone },
            { label: "Email", value: lead.email ?? <span className="text-muted-foreground">Not given</span> },
            { label: "Found us through", value: lead.source.campaign ? `${CHANNEL[lead.source.channel]}, ${lead.source.campaign}` : CHANNEL[lead.source.channel] },
            { label: "Asked", value: formatDateTime(lead.createdAt) },
            { label: "Status", value: LEAD_STATUS[lead.status].label },
          ]}
        />
      </DetailSection>
    </DetailSheet>
  );
}
