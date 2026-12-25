import { type PaymentAnomaly, ResolveAnomalyInput } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import { p4b } from "@/api/phase4b";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { invalidate } from "@/lib/optimistic";
import { MISMATCH_WORDS, resolveProblem } from "@/lib/payment-words";
import { useSession } from "@/lib/session";
import { useReturnFocus } from "@/lib/use-return-focus";

type Target = { item: PaymentAnomaly; where: string };
type Props = { target: Target | null; onClose: () => void; /** Where focus goes when the item (and its button) is gone. */ fallbackFocus: () => void };

export function ResolveDialog({ target, onClose, fallbackFocus }: Props) {
  const returnFocus = useReturnFocus(target !== null);
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={(event) => {
          returnFocus.onCloseAutoFocus(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          fallbackFocus();
        }}
      >
        {target ? <ResolveForm key={target.item.id} {...target} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ResolveForm({ item, where, onClose }: Target & { onClose: () => void }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const form = useForm({ resolver: zodResolver(ResolveAnomalyInput), defaultValues: { note: "" } });
  const resolve = useMutation({
    mutationFn: (input: ResolveAnomalyInput) => p4b.resolveAnomaly(item.id, input),
    // Waits for the lists to be read again, so the handled item is gone before the dialog closes.
    onSettled: () => invalidate(queryClient, persona.id, "reconciliation"),
  });
  const { errors } = form.formState;
  const done = resolve.error instanceof ApiError && resolve.error.code === "anomaly_already_resolved";

  const submit = form.handleSubmit((input) =>
    resolve.mutate(input, {
      onSuccess: () => {
        toast.success("Marked as handled", { description: "Your note is kept on the record." });
        onClose();
      },
      onError: (e) => {
        const note = e instanceof ApiError ? e.fields.find((f) => f.path === "note") : undefined;
        if (note) form.setError("note", { message: note.message }, { shouldFocus: true });
      },
    }),
  );
  // A refused note is shown under the box; anything else is said above the buttons.
  const problem = resolve.isError && !errors.note ? resolveProblem(resolve.error) : null;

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
            <Textarea id="resolve-note" rows={3} maxLength={550} autoComplete="off" aria-invalid={Boolean(errors.note)} aria-describedby={errors.note ? "resolve-note-help resolve-note-error" : "resolve-note-help"} {...form.register("note")} />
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
        <Button variant="outline" onClick={onClose}>
          {done ? "Close" : "Cancel"}
        </Button>
        {done ? null : (
          <Button type="submit" form="resolve-form" disabled={resolve.isPending}>
            {resolve.isPending ? "Saving…" : "Mark handled"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
