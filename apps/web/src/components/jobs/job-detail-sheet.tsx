import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { Check, Circle, ListChecks, MapPin } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import type { JobDetail } from "@dispatchly/shared";
import { queries } from "@/api/queries";
import type { Job } from "@/api/types";
import { PersonAvatar } from "@/components/common/person-avatar";
import { Truncate } from "@/components/data-table/cells";
import { DetailList, DetailSection, DetailSheet, QuickAction } from "@/components/detail-sheet";
import { JobInvoiceAction } from "@/components/invoices/job-invoice-action";
import { JobPayouts } from "@/components/pay/job-payouts";
import { PhotoThumb } from "@/components/photos/photo-thumb";
import { EmptyState, ErrorState } from "@/components/states/states";
import { JobStatusLabel } from "@/components/status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, formatMoney, formatTime } from "@/lib/format";
import { checklistProgress, finishBlockedMessage, openRequired } from "@/lib/job-rules";
import type { Lookups } from "@/lib/lookups";
import { useSession } from "@/lib/session";
import { ReopenDialog } from "./reopen-dialog";
import { useJobMutations } from "./use-job-mutations";

const dateInput = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const timeInput = (iso: string) => `${String(new Date(iso).getHours()).padStart(2, "0")}:${String(new Date(iso).getMinutes()).padStart(2, "0")}`;

const TimeForm = z
  .object({ date: z.string().min(1, "Choose a date."), start: z.string().min(1, "Choose a start."), end: z.string().min(1, "Choose an end.") })
  .refine((v) => new Date(`${v.date}T${v.end}`) > new Date(`${v.date}T${v.start}`), { message: "The end must be after the start.", path: ["end"] })
  .refine((v) => new Date(`${v.date}T${v.end}`).getTime() - new Date(`${v.date}T${v.start}`).getTime() <= 12 * 3_600_000, { message: "A job is at most 12 hours.", path: ["end"] });
type TimeForm = z.infer<typeof TimeForm>;

/**
 * A way to move a job that needs no dragging: pick a date and times. It goes through the same check as the calendar,
 * so a clash opens the same dialog.
 */
function ChangeTime({ job, detail }: { job: Job; detail: JobDetail }) {
  const { schedule } = useJobMutations();
  const form = useForm<TimeForm>({ resolver: zodResolver(TimeForm), defaultValues: { date: dateInput(detail.scheduledStart), start: timeInput(detail.scheduledStart), end: timeInput(detail.scheduledEnd) } });
  const { errors } = form.formState;
  const submit = form.handleSubmit((v) => {
    const startsAt = new Date(`${v.date}T${v.start}`).toISOString();
    const endsAt = new Date(`${v.date}T${v.end}`).toISOString();
    if (startsAt === job.startsAt && endsAt === job.endsAt) return toast("That is the time it already has.");
    schedule.mutate({ job, startsAt, endsAt, assigneeId: job.assigneeId, message: `Moved ${job.customerName} to ${formatTime(startsAt)}` });
  });
  return (
    <form onSubmit={submit} noValidate className="grid gap-3" aria-label="Change the time">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field data-invalid={Boolean(errors.date)}>
          <FieldLabel htmlFor="jd-date">Date</FieldLabel>
          <Input id="jd-date" type="date" aria-invalid={Boolean(errors.date)} {...form.register("date")} />
          <FieldError errors={[errors.date]} />
        </Field>
        <Field data-invalid={Boolean(errors.start)}>
          <FieldLabel htmlFor="jd-start">Start</FieldLabel>
          <Input id="jd-start" type="time" step={900} aria-invalid={Boolean(errors.start)} {...form.register("start")} />
          <FieldError errors={[errors.start]} />
        </Field>
        <Field data-invalid={Boolean(errors.end)}>
          <FieldLabel htmlFor="jd-end">End</FieldLabel>
          <Input id="jd-end" type="time" step={900} aria-invalid={Boolean(errors.end)} {...form.register("end")} />
          <FieldError errors={[errors.end]} />
        </Field>
      </div>
      <Button type="submit" variant="secondary" className="justify-self-start" disabled={schedule.isPending}>
        {schedule.isPending ? "Checking…" : "Move the job"}
      </Button>
    </form>
  );
}

function CancelDialog({ job, open, onOpenChange }: { job: Job; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { cancel } = useJobMutations();
  const form = useForm<{ reason: string }>({ resolver: zodResolver(z.object({ reason: z.string().trim().min(3, "Say why in at least 3 characters.").max(500) })), defaultValues: { reason: "" } });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Cancel the job for {job.customerName}?</DialogTitle>
          <DialogDescription>The cleaner is told it is off. Say why, so there is a record.</DialogDescription>
        </DialogHeader>
        <form
          id="cancel-form"
          noValidate
          onSubmit={form.handleSubmit((v) =>
            cancel.mutate({ job, reason: v.reason }, { onSuccess: () => onOpenChange(false) }),
          )}
        >
          <Field data-invalid={Boolean(form.formState.errors.reason)}>
            <FieldLabel htmlFor="cancel-reason">Reason</FieldLabel>
            <Textarea id="cancel-reason" rows={3} maxLength={500} aria-invalid={Boolean(form.formState.errors.reason)} {...form.register("reason")} />
            <FieldError errors={[form.formState.errors.reason]} />
          </Field>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Keep the job
          </Button>
          <Button type="submit" form="cancel-form" disabled={cancel.isPending}>
            {cancel.isPending ? "Cancelling…" : "Cancel the job"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Body({ job, detail, lk }: { job: Job; detail: JobDetail; lk: Lookups }) {
  const { persona } = useSession();
  const addr = detail.address;
  const { done, total } = checklistProgress(detail.checklist);
  const missing = openRequired(detail.checklist);
  const movable = detail.status === "SCHEDULED" || detail.status === "IN_PROGRESS";
  return (
    <>
      <DetailSection title="The visit">
        <DetailList
          items={[
            { label: "Address", value: [addr.line1, addr.line2, addr.postcode].filter(Boolean).join(", ") || "No address yet" },
            ...(addr.contactName ? [{ label: "Site contact", value: addr.contactName }] : []),
            ...(addr.accessNotes ? [{ label: "Getting in", value: addr.accessNotes }] : []),
            { label: "Starts", value: formatDateTime(detail.scheduledStart) },
            { label: "Ends", value: formatTime(detail.scheduledEnd) },
            ...(detail.priceMinor === null ? [] : [{ label: "Price", value: formatMoney(detail.priceMinor) }]),
          ]}
        />
      </DetailSection>
      <DetailSection title={detail.assignees.length === 1 ? "Cleaner" : "Crew"}>
        {detail.assignees.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nobody is on this job yet. Drag it to a cleaner on the calendar.</p>
        ) : (
          <ul className="grid gap-2">
            {detail.assignees.map((a) => (
              <li key={a.userId} className="flex min-w-0 items-center gap-3">
                <PersonAvatar name={a.name} size="md" />
                <span className="grid min-w-0">
                  <Truncate className="text-sm font-medium">{a.name}</Truncate>
                  <span className="text-xs text-muted-foreground">
                    {a.isLead ? "Leads this job · " : ""}
                    {a.kind === "SUBCONTRACTOR" ? "Partner team" : "Cleaner"}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </DetailSection>
      {(persona.role === "ADMIN" || persona.role === "CITY_MANAGER") && detail.assignees.some((a) => a.kind === "SUBCONTRACTOR") ? <JobPayouts jobId={detail.id} jobReference={job.reference} /> : null}
      <DetailSection title="Checklist" action={<span className="text-xs text-muted-foreground nums">{done} of {total} ticked</span>}>
        {total === 0 ? (
          <p className="text-sm text-muted-foreground">No checklist on this job.</p>
        ) : (
          <>
            <Progress value={(done / total) * 100} aria-label="Checklist progress" className="h-1.5" />
            <ul className="grid gap-1.5">
              {detail.checklist.map((i) => (
                <li key={i.id} className="flex items-start gap-2 text-sm">
                  {i.done ? <Check aria-hidden className="mt-0.5 size-4 shrink-0" /> : <Circle aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                  <span className={i.done ? "min-w-0 break-words text-muted-foreground" : "min-w-0 break-words"}>
                    {i.label}
                    <span className="sr-only">{i.done ? ", ticked" : ", not ticked"}</span>
                    {i.required && !i.done ? <span className="ml-1.5 rounded-full bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium">Required</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {detail.status === "IN_PROGRESS" && missing.length > 0 ? (
          <Alert data-testid="finish-blocked">
            <ListChecks aria-hidden />
            <AlertTitle>Can’t be marked finished yet</AlertTitle>
            <AlertDescription>{finishBlockedMessage(missing.length)} The cleaner ticks them on their phone.</AlertDescription>
          </Alert>
        ) : null}
      </DetailSection>
      <DetailSection title="Photos" action={<span className="text-xs text-muted-foreground nums">{detail.photos.length}</span>}>
        {detail.photos.length === 0 ? (
          <p className="text-sm text-muted-foreground">No photos yet. Cleaners add before and after photos from their phone.</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {detail.photos.map((p) => (
              <li key={p.id} className="min-w-0">
                <PhotoThumb jobId={detail.id} photo={p} />
              </li>
            ))}
          </ul>
        )}
      </DetailSection>
      {detail.notes ? (
        <DetailSection title="Cleaner’s note">
          <p className="text-sm break-words whitespace-pre-line">{detail.notes}</p>
        </DetailSection>
      ) : null}
      {movable && persona.role !== "SUBCONTRACTOR" ? (
        <DetailSection title="Change the time">
          <ChangeTime job={job} detail={detail} />
        </DetailSection>
      ) : null}
      {detail.overrides.length > 0 ? (
        <DetailSection title="Booked over a clash">
          <ul className="grid gap-2 text-sm">
            {detail.overrides.map((o, i) => (
              <li key={`${o.userId}-${i}`} className="grid gap-0.5">
                <span className="font-medium">{o.userName}</span>
                <span className="break-words text-muted-foreground">“{o.reason}” · {o.actorName}, {formatDateTime(o.at)}</span>
              </li>
            ))}
          </ul>
        </DetailSection>
      ) : null}
      <DetailSection title="History">
        <ol className="grid gap-1.5 text-sm">
          {detail.events.map((e) => (
            <li key={e.id} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 break-words">{e.from ? `${e.from.replace("_", " ").toLowerCase()} to ${e.to.replace("_", " ").toLowerCase()}` : `Booked`}{e.actorName ? ` by ${e.actorName}` : ""}</span>
              <span className="shrink-0 text-xs text-muted-foreground nums">{formatDateTime(e.at)}</span>
            </li>
          ))}
        </ol>
      </DetailSection>
      <p className="sr-only">{lk.city(detail.cityId)}</p>
    </>
  );
}

/** A job's whole story for a manager. Actions follow the one-step rules; the checklist gate is explained, not just refused. */
export function JobDetailSheet({ job, lk, onClose }: { job: Job | undefined; lk: Lookups; onClose: () => void }) {
  const { persona } = useSession();
  const [cancelling, setCancelling] = useState(false);
  const [reopening, setReopening] = useState(false);
  const { status } = useJobMutations();
  const query = useQuery({ ...queries.jobDetail(persona.id, job?.id ?? ""), enabled: Boolean(job) });
  if (!job) return null;
  const detail = query.data;
  const state = detail?.status ?? job.status;
  const missing = detail ? openRequired(detail.checklist).length : 0;
  const manager = persona.role === "ADMIN" || persona.role === "CITY_MANAGER";
  const act = (to: "IN_PROGRESS" | "DONE") => status.mutate({ job, to }, { onSuccess: () => void query.refetch() });
  return (
    <>
      <DetailSheet
        open
        onOpenChange={(o) => !o && onClose()}
        title={job.customerName}
        subtitle={`${job.reference} · ${lk.service(job.serviceId)} in ${lk.city(job.cityId)}`}
        avatarName={job.customerName}
        status={<JobStatusLabel status={state} />}
        quickActions={
          <QuickAction href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(job.address)}`} label="Directions">
            <MapPin aria-hidden />
          </QuickAction>
        }
        footer={
          manager && detail ? (
            <>
              {state === "SCHEDULED" || state === "IN_PROGRESS" ? (
                <Button variant="outline" onClick={() => setCancelling(true)}>
                  Cancel job
                </Button>
              ) : null}
              {state === "SCHEDULED" ? <Button onClick={() => act("IN_PROGRESS")}>Start cleaning</Button> : null}
              {state === "IN_PROGRESS" ? (
                <Button onClick={() => act("DONE")} disabled={missing > 0 || status.isPending} aria-describedby={missing > 0 ? "finish-why" : undefined}>
                  Mark as finished
                </Button>
              ) : null}
              {state === "DONE" ? (
                <Button variant="outline" onClick={() => setReopening(true)}>
                  Reopen job
                </Button>
              ) : null}
              <JobInvoiceAction job={{ id: job.id, reference: job.reference, customerName: job.customerName, cityId: job.cityId, serviceId: job.serviceId }} status={state} hasQuote={detail.quoteId !== null} />
              {missing > 0 && state === "IN_PROGRESS" ? (
                <p id="finish-why" className="basis-full text-xs text-muted-foreground">
                  {finishBlockedMessage(missing)}
                </p>
              ) : null}
            </>
          ) : null
        }
      >
        {query.isPending ? (
          <div role="status" className="grid gap-3">
            <span className="sr-only">Loading the job…</span>
            <Skeleton className="h-28 rounded-2xl" />
            <Skeleton className="h-40 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
          </div>
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} what="this job" />
        ) : detail ? (
          <Body job={job} detail={detail} lk={lk} />
        ) : (
          <EmptyState icon={ListChecks} title="Nothing to show" description="This job has no details yet." size="compact" />
        )}
      </DetailSheet>
      <CancelDialog job={job} open={cancelling} onOpenChange={setCancelling} />
      <ReopenDialog
        job={state === "DONE" ? job : null}
        open={reopening}
        onCancel={() => setReopening(false)}
        onDone={() => {
          setReopening(false);
          void query.refetch();
        }}
      />
    </>
  );
}
