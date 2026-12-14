import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ApiError } from "@/api/client";
import { p3 } from "@/api/phase3";
import { queries } from "@/api/queries";
import { SelectField } from "@/components/forms/fields";
import { FormSheet } from "@/components/forms/form-sheet";
import { ConflictDeclined, useScheduleGuard } from "@/components/schedule/schedule-guard";
import { EmptyState } from "@/components/states/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime, formatMoney } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { invalidate } from "@/lib/optimistic";
import { useScope, useSession } from "@/lib/session";
import { CrewSuggestions } from "./crew-suggestions";
import { ClipboardCheck } from "lucide-react";

const BookForm = z
  .object({
    quoteId: z.string().min(1, "Choose the quote you are booking."),
    serviceId: z.string().min(1, "Choose the type of cleaning."),
    line1: z.string().trim().min(1, "Enter the street address.").max(200),
    postcode: z.string().trim().min(1, "Enter the postcode.").max(12),
    accessNotes: z.string().trim().max(500).optional(),
    date: z.string().min(1, "Choose a date."),
    start: z.string().min(1, "Choose a start time."),
    end: z.string().min(1, "Choose an end time."),
  })
  .refine((v) => new Date(`${v.date}T${v.end}`) > new Date(`${v.date}T${v.start}`), { message: "The end must be after the start.", path: ["end"] })
  .refine((v) => new Date(`${v.date}T${v.end}`).getTime() - new Date(`${v.date}T${v.start}`).getTime() <= 12 * 3_600_000, { message: "A job is at most 12 hours.", path: ["end"] });
type BookForm = z.infer<typeof BookForm>;

const tomorrow = () => {
  const d = new Date(Date.now() + 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Book an accepted quote: where, when, and who. The crew list suggests people for exactly that slot and says why.
 * The deposit and price are the quote's own (the API works them out); nothing here recomputes money.
 */
export function BookingSheet({ open, onOpenChange, initial }: { open: boolean; onOpenChange: (o: boolean) => void; initial?: { date?: string; start?: string; end?: string; userId?: string } }) {
  const { persona } = useSession();
  const scope = useScope();
  const lk = useLookups();
  const guard = useScheduleGuard();
  const queryClient = useQueryClient();
  const quotes = useQuery({ ...queries.acceptedQuotes(scope), enabled: open });
  const [crew, setCrew] = useState<string[]>(initial?.userId ? [initial.userId] : []);
  const [outside, setOutside] = useState(false);
  const form = useForm<BookForm>({
    resolver: zodResolver(BookForm),
    defaultValues: { quoteId: "", serviceId: "", line1: "", postcode: "", accessNotes: "", date: initial?.date ?? tomorrow(), start: initial?.start ?? "09:00", end: initial?.end ?? "11:00" },
  });
  const { errors } = form.formState;
  const [quoteId, serviceId, date, start, end] = useWatch({ control: form.control, name: ["quoteId", "serviceId", "date", "start", "end"] });
  const quote = quotes.data?.items.find((q) => q.id === quoteId);
  const startsAt = date && start ? new Date(`${date}T${start}`) : null;
  const endsAt = date && end ? new Date(`${date}T${end}`) : null;
  const slotOk = startsAt && endsAt && !Number.isNaN(startsAt.getTime()) && endsAt > startsAt && endsAt.getTime() - startsAt.getTime() <= 12 * 3_600_000;

  const book = useMutation({
    mutationFn: ({ v, allowOutsideArea }: { v: BookForm; allowOutsideArea: boolean }) =>
      guard.attempt(
        (override) =>
          p3.booking.create({
            quoteId: v.quoteId,
            serviceId: v.serviceId,
            address: { line1: v.line1, postcode: v.postcode, ...(v.accessNotes ? { accessNotes: v.accessNotes } : {}) },
            startsAt: new Date(`${v.date}T${v.start}`).toISOString(),
            endsAt: new Date(`${v.date}T${v.end}`).toISOString(),
            crewUserIds: crew,
            allowOutsideArea,
            ...(override ? { override } : {}),
          }),
        `${quote?.customerName ?? "this job"} on ${formatDateTime(new Date(`${v.date}T${v.start}`).toISOString())}`,
      ),
    onSuccess: (res) => {
      toast.success(`${res.job.reference} booked for ${formatDateTime(res.job.scheduledStart)}`, {
        description: res.warnings[0] ?? (res.job.assignees.length ? `${res.job.assignees.map((a) => a.name).join(", ")} will see it on their Today page.` : "Nobody is on it yet. Drag it to a cleaner on the calendar."),
      });
      form.reset();
      setCrew([]);
      setOutside(false);
      onOpenChange(false);
    },
    onError: (e) => {
      if (e instanceof ConflictDeclined) return;
      if (e instanceof ApiError && e.code === "outside_service_area") return setOutside(true);
      if (e instanceof ApiError && e.status === 422 && e.fields.length) {
        for (const f of e.fields) {
          const name = f.path.replace(/^address\./, "line1") as keyof BookForm;
          if (name in form.getValues()) form.setError(name, { message: f.message });
        }
      }
      toast.error(e.message);
    },
    onSettled: () => invalidate(queryClient, persona.id, "jobs", "quotes", "dashboard", "schedule"),
  });

  const noQuotes = quotes.isSuccess && quotes.data.items.length === 0;
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Book a job"
      description="Pick a quote the customer has accepted, then where and when. We suggest who is free."
      submitLabel="Book job"
      pending={book.isPending}
      onSubmit={form.handleSubmit((v) => {
        setOutside(false);
        book.mutate({ v, allowOutsideArea: false });
      })}
    >
      {quotes.isPending ? (
        <div role="status" className="grid gap-3">
          <span className="sr-only">Loading accepted quotes…</span>
          <Skeleton className="h-10 rounded-lg" />
          <Skeleton className="h-10 rounded-lg" />
          <Skeleton className="h-32 rounded-xl" />
        </div>
      ) : quotes.isError ? (
        <Alert>
          <TriangleAlert aria-hidden />
          <AlertTitle>We couldn’t load the accepted quotes</AlertTitle>
          <AlertDescription>
            {quotes.error.message}{" "}
            <button type="button" className="underline underline-offset-4" onClick={() => void quotes.refetch()}>
              Try again
            </button>
          </AlertDescription>
        </Alert>
      ) : noQuotes ? (
        <EmptyState icon={ClipboardCheck} size="panel" title="No accepted quotes to book" description="A job is booked from a quote the customer has accepted. Send a quote first; it shows up here once they agree." />
      ) : (
        <FieldGroup>
          <SelectField
            control={form.control}
            name="quoteId"
            label="Accepted quote"
            placeholder="Choose a quote"
            error={errors.quoteId}
            options={(quotes.data?.items ?? []).map((q) => ({ value: q.id, label: `${q.customerName} · ${formatMoney(q.totalMinor)}` }))}
          />
          {quote ? (
            <p className="-mt-2 text-xs text-muted-foreground nums" data-testid="quote-money">
              Total {formatMoney(quote.totalMinor)}. Deposit {formatMoney(quote.depositMinor)}, balance {formatMoney(quote.balanceMinor)}.
            </p>
          ) : null}
          <SelectField control={form.control} name="serviceId" label="Type of cleaning" placeholder="Choose a cleaning" error={errors.serviceId} options={lk.services.map((s) => ({ value: s.id, label: s.name }))} />
          <Field data-invalid={Boolean(errors.line1)}>
            <FieldLabel htmlFor="bk-line1">Street address</FieldLabel>
            <Input id="bk-line1" autoComplete="street-address" aria-invalid={Boolean(errors.line1)} {...form.register("line1")} />
            <FieldError errors={[errors.line1]} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={Boolean(errors.postcode)}>
              <FieldLabel htmlFor="bk-postcode">Postcode</FieldLabel>
              <Input id="bk-postcode" inputMode="numeric" autoComplete="postal-code" aria-invalid={Boolean(errors.postcode)} {...form.register("postcode")} />
              <FieldDescription>We check it against the area this city covers.</FieldDescription>
              <FieldError errors={[errors.postcode]} />
            </Field>
            <Field data-invalid={Boolean(errors.accessNotes)}>
              <FieldLabel htmlFor="bk-access">Getting in (optional)</FieldLabel>
              <Input id="bk-access" aria-invalid={Boolean(errors.accessNotes)} {...form.register("accessNotes")} />
              <FieldError errors={[errors.accessNotes]} />
            </Field>
          </div>
          {outside ? (
            <Alert data-testid="outside-area">
              <TriangleAlert aria-hidden />
              <AlertTitle>That address is outside the area we cover</AlertTitle>
              <AlertDescription className="grid gap-2">
                <span>You can still book it on purpose. A note about it is saved with the job.</span>
                <Button type="button" size="sm" variant="secondary" className="justify-self-start" disabled={book.isPending} onClick={form.handleSubmit((v) => book.mutate({ v, allowOutsideArea: true }))}>
                  Book it anyway
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field data-invalid={Boolean(errors.date)}>
              <FieldLabel htmlFor="bk-date">Date</FieldLabel>
              <Input id="bk-date" type="date" aria-invalid={Boolean(errors.date)} {...form.register("date")} />
              <FieldError errors={[errors.date]} />
            </Field>
            <Field data-invalid={Boolean(errors.start)}>
              <FieldLabel htmlFor="bk-start">Start</FieldLabel>
              <Input id="bk-start" type="time" step={900} aria-invalid={Boolean(errors.start)} {...form.register("start")} />
              <FieldError errors={[errors.start]} />
            </Field>
            <Field data-invalid={Boolean(errors.end)}>
              <FieldLabel htmlFor="bk-end">End</FieldLabel>
              <Input id="bk-end" type="time" step={900} aria-invalid={Boolean(errors.end)} {...form.register("end")} />
              <FieldError errors={[errors.end]} />
            </Field>
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Who does it</legend>
            {quote && serviceId && slotOk && startsAt && endsAt ? (
              <CrewSuggestions cityId={quote.cityId} serviceId={serviceId} startsAt={startsAt.toISOString()} endsAt={endsAt.toISOString()} selected={crew} onChange={setCrew} />
            ) : (
              <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">Choose a quote, the type of cleaning and a valid time, and we’ll suggest who is free.</p>
            )}
            {crew.length === 0 && quote && serviceId && slotOk ? <p className="text-xs text-muted-foreground">You can book without a cleaner and assign one later from the calendar.</p> : null}
          </fieldset>
        </FieldGroup>
      )}
    </FormSheet>
  );
}
