import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { api } from "@/api";
import { QuickJobForm } from "@/api/schemas";
import { SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle } from "@/components/ui/popover";
import { formatTime } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";
import { invalidate } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

export interface Slot {
  assigneeId: string;
  cityId: string;
  startsAt: string;
  endsAt: string;
}

/**
 * The quick "book a job here" form that opens from an empty slot. Time and cleaner
 * come from the slot; the rest is the four things we must know to send someone.
 */
export function QuickCreateContent({ slot, lk, onDone }: { slot: Slot; lk: Lookups; onDone: () => void }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const form = useForm<z.input<typeof QuickJobForm>, unknown, QuickJobForm>({
    resolver: zodResolver(QuickJobForm),
    defaultValues: { customerName: "", address: "", serviceId: lk.services[0]?.id ?? "", price: "" as unknown as number },
  });
  const { errors } = form.formState;
  const create = useMutation({
    mutationFn: (v: QuickJobForm) =>
      api.jobs.create({ customerName: v.customerName, address: v.address, serviceId: v.serviceId, cityId: slot.cityId, assigneeId: slot.assigneeId, startsAt: slot.startsAt, endsAt: slot.endsAt, priceMinor: Math.round(v.price * 100) }),
    onSuccess: (j) => {
      toast.success(`Booked ${j.customerName} at ${formatTime(j.startsAt)}`, { description: `${lk.person(j.assigneeId)} can see it on their Today page now.` });
      onDone();
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => invalidate(queryClient, persona.id, "jobs", "dashboard"),
  });
  return (
    <PopoverContent className="w-80" align="start" side="bottom" onOpenAutoFocus={(e) => (e.preventDefault(), form.setFocus("customerName"))}>
      <PopoverHeader>
        <PopoverTitle>Book a job here</PopoverTitle>
        <PopoverDescription className="nums">
          {lk.person(slot.assigneeId)}, {formatTime(slot.startsAt)} – {formatTime(slot.endsAt)}
        </PopoverDescription>
      </PopoverHeader>
      <form className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))} noValidate>
        <FieldGroup className="gap-3">
          <Field data-invalid={Boolean(errors.customerName)}>
            <FieldLabel htmlFor="qc-customer">Customer</FieldLabel>
            <Input id="qc-customer" autoComplete="off" aria-invalid={Boolean(errors.customerName)} {...form.register("customerName")} />
            <FieldError errors={[errors.customerName]} />
          </Field>
          <Field data-invalid={Boolean(errors.address)}>
            <FieldLabel htmlFor="qc-address">Address</FieldLabel>
            <Input id="qc-address" autoComplete="street-address" aria-invalid={Boolean(errors.address)} {...form.register("address")} />
            <FieldError errors={[errors.address]} />
          </Field>
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <SelectField control={form.control} name="serviceId" label="Cleaning" placeholder="Choose" error={errors.serviceId} options={lk.services.map((s) => ({ value: s.id, label: s.name }))} />
            <Field data-invalid={Boolean(errors.price)}>
              <FieldLabel htmlFor="qc-price">Price (₱)</FieldLabel>
              <Input id="qc-price" inputMode="decimal" placeholder="3500" aria-invalid={Boolean(errors.price)} {...form.register("price")} />
              <FieldError errors={[errors.price]} />
            </Field>
          </div>
        </FieldGroup>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={create.isPending}>
            {create.isPending ? "Booking…" : "Book job"}
          </Button>
        </div>
      </form>
    </PopoverContent>
  );
}
