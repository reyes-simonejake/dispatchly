import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { api } from "@/api";
import { CreateInvoiceForm } from "@/api/schemas";
import { SelectField } from "@/components/forms/fields";
import { FormSheet } from "@/components/forms/form-sheet";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useLookups } from "@/lib/lookups";
import { useSession } from "@/lib/session";

export function CreateInvoiceSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { persona } = useSession();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const form = useForm<z.input<typeof CreateInvoiceForm>, unknown, CreateInvoiceForm>({
    resolver: zodResolver(CreateInvoiceForm),
    defaultValues: { customerName: "", cityId: persona.cityId ?? "", amount: "" as unknown as number, termsDays: 14, sendNow: true },
  });
  const { errors } = form.formState;
  const create = useMutation({
    mutationFn: (v: CreateInvoiceForm) =>
      api.invoices.create({ customerName: v.customerName, cityId: v.cityId, totalMinor: Math.round(v.amount * 100), termsDays: v.termsDays, send: v.sendNow }),
    onSuccess: (inv) => {
      toast.success(inv.status === "SENT" ? `${inv.number} sent to ${inv.customerName}` : `${inv.number} saved. It hasn’t been sent yet.`);
      form.reset();
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [persona.id, "invoices"] }),
  });
  return (
    <FormSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Create invoice"
      description="For work that wasn’t booked as a job. Bills for finished jobs are made for you."
      submitLabel="Create invoice"
      pending={create.isPending}
      onSubmit={form.handleSubmit((v) => create.mutate(v))}
    >
      <FieldGroup>
        <Field data-invalid={Boolean(errors.customerName)}>
          <FieldLabel htmlFor="inv-customer">Bill to</FieldLabel>
          <Input id="inv-customer" autoComplete="off" aria-invalid={Boolean(errors.customerName)} {...form.register("customerName")} />
          <FieldError errors={[errors.customerName]} />
        </Field>
        <SelectField
          control={form.control}
          name="cityId"
          label="City"
          placeholder="Choose a city"
          error={errors.cityId}
          options={lk.cities.filter((c) => persona.cityId === null || c.id === persona.cityId).map((c) => ({ value: c.id, label: c.name }))}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.amount)}>
            <FieldLabel htmlFor="inv-amount">Total including VAT (₱)</FieldLabel>
            <Input id="inv-amount" inputMode="decimal" placeholder="3500.00" aria-invalid={Boolean(errors.amount)} {...form.register("amount")} />
            <FieldError errors={[errors.amount]} />
          </Field>
          <SelectField
            control={form.control}
            name="termsDays"
            label="Pay within"
            placeholder="Choose"
            error={errors.termsDays}
            options={[
              { value: "0", label: "Straight away" },
              { value: "7", label: "7 days" },
              { value: "14", label: "14 days" },
              { value: "30", label: "30 days" },
            ]}
          />
        </div>
        <Field orientation="horizontal">
          <Controller
            control={form.control}
            name="sendNow"
            render={({ field }) => <Checkbox id="inv-send" checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />}
          />
          <div className="grid gap-0.5">
            <FieldLabel htmlFor="inv-send">Send it now</FieldLabel>
            <FieldDescription>Untick to save it and check it before sending.</FieldDescription>
          </div>
        </Field>
      </FieldGroup>
    </FormSheet>
  );
}
