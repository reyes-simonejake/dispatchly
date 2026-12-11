import type { LeadDetail, RoutingDecision } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRightLeft, ChevronDown } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { PersonAvatar } from "@/components/common/person-avatar";
import { DetailSection } from "@/components/detail-sheet";
import { SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatWhen } from "@/lib/format";
import { routingFor, routingLine } from "@/lib/routing-view";
import { useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { useLeadMutations } from "./use-lead-mutations";

const QUICK_REASON = "Quick hand-over from the inbox";
const KIND: Record<RoutingDecision["kind"], string> = {
  INITIAL: "First assignment",
  SLA_BREACH: "Passed on: no reply in time",
  MANUAL: "Changed by a manager",
  CAPACITY: "Waiting for someone with room",
  ESCALATED: "Raised to a manager",
};

const HandOver = z.object({
  assigneeId: z.string().min(1, "Choose who takes it."),
  reason: z.union([z.literal(""), z.string().trim().min(3, "Say why in a few words.").max(500, "Keep it under 500 letters.")]),
});
type HandOver = z.infer<typeof HandOver>;

const isOpen = (l: LeadDetail) => l.status === "NEW" || l.status === "ASSIGNED" || l.status === "CONTACTED" || l.status === "QUOTED";

/** Why this person has the inquiry, and (for managers) one click to give it to someone else. */
export function RoutingPanel({ lead, canReassign }: { lead: LeadDetail; canReassign: boolean }) {
  const now = useNow();
  const { persona } = useSession();
  const routing = routingFor(persona.role, lead);
  const { reassign } = useLeadMutations();
  const [choosing, setChoosing] = useState(false);
  const form = useForm<HandOver>({ resolver: zodResolver(HandOver), defaultValues: { assigneeId: "", reason: "" } });
  const latest = lead.routing.at(-1);
  const shownLatest = routing.at(-1);
  // Everyone the router looked at, minus who has it now: those with room first, least busy first.
  const others = (latest?.candidates ?? [])
    .filter((c) => c.userId !== lead.assigneeId)
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.openLeads - b.openLeads);
  const suggested = others.find((c) => c.eligible);

  const give = (assigneeId: string, reason: string) => {
    const name = others.find((c) => c.userId === assigneeId)?.name ?? "They";
    reassign.mutate(
      { lead, assigneeId, assigneeName: name, reason: reason || QUICK_REASON },
      {
        onSuccess: () => {
          form.reset();
          setChoosing(false);
        },
      },
    );
  };

  return (
    <>
      <DetailSection title="Looked after by">
        <div className="flex items-center gap-3">
          {lead.assigneeName ? <PersonAvatar name={lead.assigneeName} size="lg" /> : <span aria-hidden className="size-10 shrink-0 rounded-full border border-dashed border-muted-foreground/60" />}
          <div className="grid min-w-0 flex-1 gap-0.5">
            <span className="truncate text-sm font-medium">{lead.assigneeName ?? "No one yet"}</span>
            <span className="text-xs text-pretty text-muted-foreground">{routingLine(persona.role, lead)}</span>
          </div>
        </div>
        {canReassign && isOpen(lead) ? (
          others.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nobody else covers this city and type of cleaning.</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {suggested ? (
                  <Button size="sm" variant="outline" className="max-w-full" disabled={reassign.isPending} onClick={() => give(suggested.userId, "")}>
                    <ArrowRightLeft aria-hidden />
                    <span className="truncate">Give to {suggested.name}</span>
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" aria-expanded={choosing} onClick={() => setChoosing((v) => !v)}>
                  Choose someone else
                </Button>
              </div>
              {choosing ? (
                <form noValidate onSubmit={form.handleSubmit((v) => give(v.assigneeId, v.reason))} className="grid gap-3">
                  <SelectField
                    control={form.control}
                    name="assigneeId"
                    label="Give to"
                    placeholder="Choose a person"
                    error={form.formState.errors.assigneeId}
                    options={others.map((c) => ({ value: c.userId, label: `${c.name} (${c.openLeads} of ${c.capacity} open)` }))}
                  />
                  <Field data-invalid={Boolean(form.formState.errors.reason)}>
                    <FieldLabel htmlFor="handover-reason">Why (optional)</FieldLabel>
                    <Input id="handover-reason" autoComplete="off" placeholder="They asked for her…" {...form.register("reason")} />
                    <FieldError errors={[form.formState.errors.reason]} />
                  </Field>
                  <Button type="submit" size="sm" className="justify-self-start" disabled={reassign.isPending}>
                    {reassign.isPending ? "Handing over…" : "Hand over"}
                  </Button>
                </form>
              ) : null}
            </>
          )
        ) : null}
      </DetailSection>

      {routing.length ? (
        <DetailSection title="How it was routed">
          <ol className="grid gap-3">
            {routing.map((d) => (
              <li key={d.id} className="grid gap-0.5">
                <p className="text-sm font-medium">{KIND[d.kind]}</p>
                {d.explanation ? <p className="text-sm break-words text-muted-foreground">{d.explanation}</p> : null}
                <p className="text-xs text-muted-foreground">
                  {formatWhen(d.at, now)}
                  {d.actorName ? ` by ${d.actorName}` : ""}
                </p>
              </li>
            ))}
          </ol>
          {shownLatest && shownLatest.candidates.length && persona.role !== "STAFF" ? (
            <details className="group text-sm">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-xs font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                <ChevronDown aria-hidden className="size-3.5 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                Who was considered ({shownLatest.candidates.length})
              </summary>
              <ul className="mt-2 grid gap-2">
                {shownLatest.candidates.map((c) => (
                  <li key={c.userId} className="grid gap-0.5 border-t border-border pt-2 text-xs">
                    <span className="flex justify-between gap-3">
                      <span className="min-w-0 truncate font-medium">
                        {c.name}
                        {c.selected ? " (picked)" : ""}
                      </span>
                      <span className="shrink-0 text-muted-foreground nums">
                        {c.openLeads} of {c.capacity} open
                      </span>
                    </span>
                    {c.reasons.length ? <span className="break-words text-muted-foreground">{c.reasons.join(", ")}</span> : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </DetailSection>
      ) : null}
    </>
  );
}
