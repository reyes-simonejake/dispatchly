import { type PaymentAnomaly, ResolveAnomalyInput } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import { p4b } from "@/api/phase4b";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { attempts, isUnknownOutcome } from "@/lib/money-attempts";
import { invalidate } from "@/lib/optimistic";
import { MISMATCH_WORDS, resolveProblem } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { useInFlight } from "@/lib/use-in-flight";
import { useOnScreen } from "@/lib/use-on-screen";
import { useReturnFocus } from "@/lib/use-return-focus";

const BUSY = "aria-disabled:cursor-default aria-disabled:opacity-50";
type Target = { item: PaymentAnomaly; where: string };
type Props = { target: Target | null; onClose: () => void; /** Where focus goes when the item (and its button) is gone. */ fallbackFocus: () => HTMLElement | null };

export function ResolveDialog({ target, onClose, fallbackFocus }: Props) {
  const returnFocus = useReturnFocus(target !== null, fallbackFocus);
  const inFlight = useInFlight({ mutationKey: ["resolve", target?.item.id] });
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && !inFlight.check() && onClose()}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" {...returnFocus}>
        {target ? <ResolveForm key={target.item.id} {...target} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ResolveForm({ item, where, onClose }: Target & { onClose: () => void }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const onScreen = useOnScreen();
  const scope = `${persona.id}:resolve:${item.id}`;
  // Read once, when the dialog opens: an earlier save that was never answered.
  const [before] = useState(() => attempts.unsure<ResolveAnomalyInput>(scope));
  const form = useForm({ resolver: zodResolver(ResolveAnomalyInput), defaultValues: before?.draft ?? { note: "" } });
  const resolve = useMutation({
    mutationKey: ["resolve", item.id],
    networkMode: "always",
    mutationFn: (input: ResolveAnomalyInput) => p4b.resolveAnomaly(item.id, input),
    onMutate: (input) => ({ triedBefore: Boolean(attempts.unsure(scope)), key: attempts.keyFor(scope, input.note, input) }),
    // These run even if the dialog has gone, so the outcome is always said.
    onSuccess: () => {
      attempts.done(scope);
      toast.success("Marked as handled", { description: "Your note is kept on the record." });
    },
    onError: (e, _input, context) => {
      if (context) attempts.failed(scope, context.key, isUnknownOutcome(e));
      if (!onScreen.current) toast.error(resolveProblem(e, context?.triedBefore), { duration: 15_000 });
    },
    // Waits for the lists to be read again, so the handled item is gone before the dialog closes, but not for ever.
    onSettled: () => Promise.race([invalidate(queryClient, persona.id, "reconciliation"), new Promise((done) => setTimeout(done, 5000))]),
  });
  const saving = resolve.isPending;
  const { errors } = form.formState;
  const done = resolve.error instanceof ApiError && resolve.error.code === "anomaly_already_resolved";

  const submit = form.handleSubmit((input) => {
    if (saving) return;
    resolve.mutate(input, {
      onSuccess: onClose,
      onError: (e) => {
        const note = e instanceof ApiError ? e.fields.find((f) => f.path === "note") : undefined;
        if (note) form.setError("note", { message: note.message }, { shouldFocus: true });
      },
    });
  });
  // A refused note is shown under the box; anything else is said above the buttons.
  const problem =
    resolve.isError && !errors.note
      ? resolveProblem(resolve.error, resolve.context?.triedBefore)
      : before && !saving && !resolve.isSuccess
        ? "We don’t know if your last try was saved. Saving again is safe."
        : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Mark as handled</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">
          {MISMATCH_WORDS[item.kind]}, {where}. This only takes it off the list. It does not move any money.
        </DialogDescription>
      </DialogHeader>
      {done ? null : (
        <form id="resolve-form" noValidate onSubmit={submit}>
          <Field data-invalid={Boolean(errors.note)}>
            <FieldLabel htmlFor="resolve-note">What did you check or do?</FieldLabel>
            <Textarea id="resolve-note" readOnly={saving} rows={3} maxLength={550} autoComplete="off" aria-invalid={Boolean(errors.note)} aria-describedby={errors.note ? "resolve-note-help resolve-note-error" : "resolve-note-help"} {...form.register("note")} />
            <FieldDescription id="resolve-note-help">3 to 500 characters. It stays on the record.</FieldDescription>
            <FieldError id="resolve-note-error" errors={[errors.note]} />
          </Field>
        </form>
      )}
      {problem ? (
        <p role="alert" className="rounded-lg bg-muted p-3 text-sm font-medium">
          {problem}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" aria-disabled={saving} className={BUSY} onClick={() => !saving && onClose()}>
          {done ? "Close" : "Cancel"}
        </Button>
        {done ? null : (
          <Button type="submit" form="resolve-form" aria-disabled={saving} className={BUSY}>
            {saving ? "Saving…" : "Mark handled"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
