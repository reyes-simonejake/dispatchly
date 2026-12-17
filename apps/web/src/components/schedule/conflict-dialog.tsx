import { zodResolver } from "@hookform/resolvers/zod";
import { CalendarX2, Clock, Plane } from "lucide-react";
import { useForm } from "react-hook-form";
import { type ScheduleConflict, ScheduleOverrideInput } from "@dispatchly/shared";
import { Truncate } from "@/components/data-table/cells";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { formatTime, formatWeekday } from "@/lib/format";
import { conflictKindLabel, type ConflictInfo, groupByPerson } from "@/lib/schedule-conflict";

const ICON = { DOUBLE_BOOKED: CalendarX2, TIME_OFF: Plane, OUTSIDE_HOURS: Clock } as const;

/** Who is not free and why, one block per person. Shared by every dialog that reports a 409 `schedule_conflict`. */
export function ConflictList({ conflicts }: { conflicts: readonly ScheduleConflict[] }) {
  const groups = groupByPerson(conflicts);
  return (
    <ul className="grid gap-2" aria-label="Who is not free">
      {groups.map((g) => (
        <li key={g.userId} className="grid min-w-0 gap-1.5 rounded-xl bg-muted p-3">
          <Truncate className="text-sm font-medium">{g.userName}</Truncate>
          <ul className="grid gap-1">
            {g.items.map((c, i) => {
              const Icon = ICON[c.kind];
              return (
                <li key={`${c.kind}-${c.startsAt}-${i}`} className="flex items-start gap-2 text-sm">
                  <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0">
                    <span className="font-medium">{conflictKindLabel(c.kind)}</span>
                    <span className="text-muted-foreground nums">
                      {" "}
                      · {formatWeekday(new Date(c.startsAt))}, {formatTime(c.startsAt)} to {formatTime(c.endsAt)}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/**
 * Shown when the API answers 409 `schedule_conflict`. It lists who is busy and why. A manager can confirm anyway with a
 * reason (the same request is sent again with `override.reason`, and the reason is saved with the job); anyone else is told why it was refused.
 */
export function ScheduleConflictDialog({ info, what, pending, onConfirm, onCancel }: { info: ConflictInfo | null; what: string; pending: boolean; onConfirm: (reason: string) => void; onCancel: () => void }) {
  const form = useForm<ScheduleOverrideInput>({ resolver: zodResolver(ScheduleOverrideInput), defaultValues: { reason: "" } });
  const { errors } = form.formState;
  const groups = info ? groupByPerson(info.conflicts) : [];
  const people = groups.length;
  return (
    <Dialog open={info !== null} onOpenChange={(o) => !o && !pending && onCancel()}>
      <DialogContent showCloseButton={false} className="max-h-[90svh] overflow-y-auto sm:max-w-lg" data-testid="conflict-dialog">
        <DialogHeader>
          <DialogTitle>{info?.overrideAllowed ? "That time clashes" : "That time can’t be booked"}</DialogTitle>
          <DialogDescription>
            {info?.overrideAllowed
              ? `${people === 1 ? "One person is" : `${people} people are`} not free for ${what}. You can still do it if you give a reason. It is saved with the job and your name.`
              : `${people === 1 ? "One person is" : `${people} people are`} not free for ${what}. Only an owner or city manager can book over a clash. Choose another time, or ask one of them.`}
          </DialogDescription>
        </DialogHeader>
        <ConflictList conflicts={info?.conflicts ?? []} />
        {info?.overrideAllowed ? (
          <form id="override-form" onSubmit={form.handleSubmit((v) => onConfirm(v.reason))} noValidate>
            <Field data-invalid={Boolean(errors.reason)}>
              <FieldLabel htmlFor="override-reason">Why are you booking it anyway?</FieldLabel>
              <Textarea id="override-reason" rows={3} maxLength={500} placeholder="For example: the customer can only do mornings, and Maria agreed to start early." aria-invalid={Boolean(errors.reason)} {...form.register("reason")} />
              <FieldDescription>At least 5 characters.</FieldDescription>
              <FieldError errors={[errors.reason]} />
            </Field>
          </form>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
            Choose another time
          </Button>
          {info?.overrideAllowed ? (
            <Button type="submit" form="override-form" disabled={pending}>
              {pending ? "Saving…" : "Book anyway"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
