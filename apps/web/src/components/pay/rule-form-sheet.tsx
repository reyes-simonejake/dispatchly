import { COMMISSION_MAX_TIERS } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, X } from "lucide-react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { IconButton } from "@/components/common/icon-button";
import { SelectField } from "@/components/forms/fields";
import { FormSheet } from "@/components/forms/form-sheet";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useLookups } from "@/lib/lookups";
import { localDay, workedExample } from "@/lib/pay-words";
import { ANY, RuleForm, termsFrom, toInput } from "./rule-form";
import { usePayMutations } from "./use-pay-mutations";

const KINDS = [
  { value: "PERCENT", label: "Percentage" },
  { value: "FLAT", label: "Fixed amount" },
  { value: "TIERED", label: "Steps" },
];

export function RuleFormSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <RuleSheet onClose={onClose} /> : null;
}

function RuleSheet({ onClose }: { onClose: () => void }) {
  const lk = useLookups();
  const { createRule } = usePayMutations();
  const form = useForm<RuleForm>({
    resolver: zodResolver(RuleForm),
    defaultValues: { serviceId: ANY, role: "STAFF", kind: "PERCENT", rate: "", flat: "", tiers: [{ upTo: "5000", rate: "" }, { upTo: "", rate: "" }], start: localDay() },
  });
  const tiers = useFieldArray({ control: form.control, name: "tiers" });
  const values = useWatch({ control: form.control }) as RuleForm;
  const { errors } = form.formState;
  const terms = termsFrom(values);
  const submit = form.handleSubmit((v) => {
    if (!createRule.isPending) createRule.mutate(toInput(v), { onSuccess: onClose });
  });

  return (
    <FormSheet open onOpenChange={(o) => !o && onClose()} title="New commission rule" description="It counts for jobs finished from its start date. Jobs finished before then keep the old rule." submitLabel="Add rule" pending={createRule.isPending} onSubmit={submit}>
      <FieldGroup className="gap-5">
        <SelectField control={form.control} name="role" label="Who earns it" placeholder="Choose" options={[{ value: "STAFF", label: "Cleaners" }, { value: "CITY_MANAGER", label: "City managers" }, { value: ANY, label: "Cleaners and city managers" }]} />
        <SelectField control={form.control} name="serviceId" label="Which cleaning" placeholder="Choose" options={[{ value: ANY, label: "Any cleaning" }, ...lk.services.map((s) => ({ value: s.id, label: s.name }))]} description="A rule for one cleaning wins over a rule for any cleaning." />
        <Field>
          <FieldLabel id="rule-kind-label">How it is worked out</FieldLabel>
          <Controller
            control={form.control}
            name="kind"
            render={({ field }) => (
              <ToggleGroup type="single" spacing={1} variant="outline" value={field.value} onValueChange={(v) => v && field.onChange(v)} aria-labelledby="rule-kind-label" className="w-full">
                {KINDS.map((k) => (
                  <ToggleGroupItem key={k.value} value={k.value} className="h-10 flex-1 rounded-full data-[state=on]:bg-ink data-[state=on]:text-ink-foreground pointer-coarse:h-11">
                    {k.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          />
        </Field>
        {values.kind === "PERCENT" ? (
          <Field data-invalid={Boolean(errors.rate)}>
            <FieldLabel htmlFor="rule-rate">Percentage of the job price before VAT</FieldLabel>
            <Input id="rule-rate" inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(errors.rate)} {...form.register("rate")} />
            <FieldError errors={[errors.rate]} />
          </Field>
        ) : values.kind === "FLAT" ? (
          <Field data-invalid={Boolean(errors.flat)}>
            <FieldLabel htmlFor="rule-flat">Amount for each job (₱)</FieldLabel>
            <Input id="rule-flat" inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(errors.flat)} {...form.register("flat")} />
            <FieldError errors={[errors.flat]} />
          </Field>
        ) : (
          <fieldset className="grid gap-3">
            <legend className="mb-1 text-sm font-medium">Steps</legend>
            <FieldDescription>Each part of a job’s price earns its own percentage.</FieldDescription>
            {tiers.fields.map((f, i) => {
              const last = i === tiers.fields.length - 1;
              const e = errors.tiers?.[i];
              return (
                <div key={f.id} className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_2.75rem] items-start gap-2">
                  <Field data-invalid={Boolean(e?.upTo)}>
                    <FieldLabel htmlFor={`tier-${i}-upto`} className="text-xs">
                      {last ? "Everything above" : "Up to (₱)"}
                    </FieldLabel>
                    {last ? (
                      <Input id={`tier-${i}-upto`} readOnly value="the step before" className="bg-muted text-muted-foreground" />
                    ) : (
                      <Input id={`tier-${i}-upto`} inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(e?.upTo)} {...form.register(`tiers.${i}.upTo`)} />
                    )}
                    <FieldError errors={[e?.upTo]} />
                  </Field>
                  <Field data-invalid={Boolean(e?.rate)}>
                    <FieldLabel htmlFor={`tier-${i}-rate`} className="text-xs">
                      Percent
                    </FieldLabel>
                    <Input id={`tier-${i}-rate`} inputMode="decimal" autoComplete="off" className="nums" aria-invalid={Boolean(e?.rate)} {...form.register(`tiers.${i}.rate`)} />
                    <FieldError errors={[e?.rate]} />
                  </Field>
                  {!last && tiers.fields.length > 2 ? (
                    <IconButton aria-label={`Remove step ${i + 1}`} size="sm" className="mt-7" onClick={() => tiers.remove(i)}>
                      <X aria-hidden />
                    </IconButton>
                  ) : null}
                </div>
              );
            })}
            {tiers.fields.length < COMMISSION_MAX_TIERS ? (
              <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => tiers.insert(tiers.fields.length - 1, { upTo: "", rate: "" })}>
                <Plus aria-hidden />
                Add a step
              </Button>
            ) : null}
          </fieldset>
        )}
        <Field data-invalid={Boolean(errors.start)}>
          <FieldLabel htmlFor="rule-start">Starts on</FieldLabel>
          <Input id="rule-start" type="date" min={localDay()} aria-invalid={Boolean(errors.start)} {...form.register("start")} />
          <FieldError errors={[errors.start]} />
        </Field>
        {/* Checked against a real sum before it is saved. */}
        <p aria-live="polite" className="rounded-xl bg-accent-soft p-3 text-sm">
          {terms ? (
            <>
              <span className="font-medium">{workedExample(terms)}</span> {terms.kind === "TIERED" ? workedExample(terms, 1_500_000) : "The crew on the job share it equally."}
            </>
          ) : (
            "Fill in the numbers to see what a job would pay."
          )}
        </p>
        {createRule.isError ? (
          <p role="alert" className="rounded-xl bg-muted p-3 text-sm font-medium">
            {createRule.error.message}
          </p>
        ) : null}
      </FieldGroup>
    </FormSheet>
  );
}
