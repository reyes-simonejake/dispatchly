import { computeInvoiceTotals, DiscountReason, QUOTE_DISCOUNT_REASON_MAX, type CreateInvoiceFromJobInput, type InvoiceDetail } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, Plus, TriangleAlert, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { ApiError } from "@/api/client";
import { queries } from "@/api/queries";
import { FormSheet } from "@/components/forms/form-sheet";
import { ItemRow, Stepper } from "@/components/quotes/quote-sheet";
import { EmptyState } from "@/components/states/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/lib/format";
import { existingInvoiceOf, invoiceProblem } from "@/lib/invoice-errors";
import { pesosToMinor } from "@/lib/quote-rules";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { useInvoiceMutations } from "./use-invoice-mutations";

const MAX_CUSTOM = 5;
const money = (label: string) => z.string().trim().max(14, "That amount is too long.").refine((v) => pesosToMinor(v) !== null, `${label}: enter pesos and centavos, like 500 or 500.50.`);

const Form = z.object({
  /** How many of each price-list item, by item id. Zero or missing means not on the invoice. */
  qty: z.record(z.string(), z.number().int().min(0).max(999)),
  custom: z.array(
    z.object({
      description: z.string().trim().min(1, "Say what this charge is for.").max(200, "Keep it under 200 characters."),
      price: money("Price").refine((v) => (pesosToMinor(v) ?? 0) > 0, "Enter a price above zero."),
      quantity: z.number().int().min(1).max(999),
    }),
  ),
  discount: money("Discount"),
  discountReason: z.string(),
});
type Form = z.infer<typeof Form>;

export interface InvoiceJob {
  id: string;
  reference: string;
  customerName: string;
  cityId: string;
  serviceId: string;
}

/**
 * Make an invoice for a finished job that was not booked from a quote: pick what was done (price list), add a custom charge if needed,
 * and a discount with its reason. The totals shown are the shared function's; the saved draft (and its number) comes back from the API.
 * A job booked from a quote never opens this: the invoice copies the quote.
 */
export function CreateInvoiceSheet({ job, open, onOpenChange, onCreated }: { job: InvoiceJob; open: boolean; onOpenChange: (o: boolean) => void; onCreated: (invoice: InvoiceDetail) => void }) {
  const { persona } = useSession();
  const { create } = useInvoiceMutations();
  const [problem, setProblem] = useState<{ message: string; existing: { id: string; number: string } | null } | null>(null);
  const items = useQuery({ ...queries.priceItems(persona.id, { cityId: job.cityId, serviceId: job.serviceId }), enabled: open });
  const list = items.data;

  const form = useForm<Form>({ resolver: zodResolver(Form), defaultValues: { qty: {}, custom: [], discount: "", discountReason: "" } });
  const { errors } = form.formState;
  const custom = useFieldArray({ control: form.control, name: "custom" });
  const [qty, customLines, discountText] = useWatch({ control: form.control, name: ["qty", "custom", "discount"] });
  const hasDiscount = (pesosToMinor(discountText) ?? 0) > 0;

  const lines = useMemo(() => {
    const picked = (list ?? []).flatMap((i) => ((qty[i.id] ?? 0) > 0 ? [{ priceItemId: i.id, quantity: qty[i.id] ?? 0, unitPriceMinor: i.unitPriceMinor }] : []));
    const typed = customLines.flatMap((c) => {
      const price = pesosToMinor(c.price) ?? 0;
      return c.description.trim() && price > 0 ? [{ description: c.description.trim(), quantity: c.quantity, unitPriceMinor: price }] : [];
    });
    return { picked, typed };
  }, [list, qty, customLines]);

  // The preview is the shared function's answer; it throws on a figure the database would refuse, and then there is nothing to show.
  const totals = useMemo(() => {
    const all = [...lines.picked, ...lines.typed];
    if (all.length === 0) return null;
    const subtotal = all.reduce((sum, l) => sum + l.quantity * l.unitPriceMinor, 0);
    try {
      return computeInvoiceTotals({ lines: all, discountMinor: Math.min(pesosToMinor(discountText) ?? 0, subtotal) });
    } catch {
      return null;
    }
  }, [lines, discountText]);

  function close(next: boolean) {
    onOpenChange(next);
    if (!next) {
      form.reset({ qty: {}, custom: [], discount: "", discountReason: "" });
      setProblem(null);
      create.reset();
    }
  }

  function submit(v: Form) {
    setProblem(null);
    const all = lines.picked.length + lines.typed.length;
    if (all === 0) return form.setError("qty", { message: "Add at least one item, with a quantity of 1 or more." });
    const subtotal = [...lines.picked, ...lines.typed].reduce((sum, l) => sum + l.quantity * l.unitPriceMinor, 0);
    const discountMinor = pesosToMinor(v.discount) ?? 0;
    if (discountMinor > subtotal) return form.setError("discount", { message: "The discount can’t be more than the lines add up to." });
    if (discountMinor > 0) {
      const reason = DiscountReason.safeParse(v.discountReason);
      if (!reason.success) return form.setError("discountReason", { message: v.discountReason.trim() ? (reason.error.issues[0]?.message ?? "Check the reason.") : "Say why, so the next person knows." });
    }
    const input: CreateInvoiceFromJobInput = {
      jobId: job.id,
      lines: [
        ...lines.picked.map((l) => ({ priceItemId: l.priceItemId, qty: l.quantity })),
        ...lines.typed.map((l) => ({ description: l.description, unitPriceMinor: l.unitPriceMinor, qty: l.quantity })),
      ],
      ...(discountMinor > 0 ? { discountMinor, discountReason: v.discountReason.trim() } : {}),
    };
    // mutateAsync, not mutate(…, callbacks): the job's button turns into "Open INV-…" as soon as the invoice exists,
    // which unmounts this sheet before a per-call callback would run.
    create.mutateAsync(input).then(
      (invoice) => {
        close(false);
        onCreated(invoice);
      },
      (e: unknown) => {
        if (e instanceof ApiError && (e.code === "discount_reason_required" || e.code === "discount_reason_without_discount")) return form.setError("discountReason", { message: invoiceProblem(e) });
        for (const f of e instanceof ApiError ? e.fields : []) {
          const name = f.path === "discountMinor" ? "discount" : f.path === "discountReason" ? "discountReason" : f.path.startsWith("lines") ? "qty" : null;
          if (name) form.setError(name, { message: f.message });
        }
        setProblem({ message: invoiceProblem(e), existing: existingInvoiceOf(e) });
      },
    );
  }

  return (
    <FormSheet
      open={open}
      onOpenChange={close}
      title="Create invoice"
      description={`For ${job.customerName}, job ${job.reference}. It starts as a draft: check it, then send it. Prices don’t include VAT yet.`}
      submitLabel="Save draft"
      pending={create.isPending}
      onSubmit={form.handleSubmit(submit)}
    >
      <FieldGroup>
        {problem ? (
          <Alert data-testid="invoice-problem">
            <TriangleAlert aria-hidden />
            <AlertTitle>The invoice can’t be saved yet</AlertTitle>
            <AlertDescription>
              {problem.message}
              {problem.existing ? (
                <>
                  {" "}
                  <Link to={`/invoices?open=${problem.existing.id}`} className="underline underline-offset-4">
                    Open {problem.existing.number}
                  </Link>
                </>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        <fieldset className="grid gap-2" aria-describedby="invoice-items-help">
          <legend className="mb-1 text-sm font-medium">What was done</legend>
          {items.isPending ? (
            <div role="status" className="grid gap-2">
              <span className="sr-only">Loading the price list…</span>
              <Skeleton className="h-16 rounded-xl" />
              <Skeleton className="h-16 rounded-xl" style={{ opacity: 0.7 }} />
            </div>
          ) : items.isError ? (
            <Alert>
              <TriangleAlert aria-hidden />
              <AlertTitle>We couldn’t load the price list</AlertTitle>
              <AlertDescription>
                {items.error.message}{" "}
                <button type="button" className="underline underline-offset-4" onClick={() => void items.refetch()}>
                  Try again
                </button>
              </AlertDescription>
            </Alert>
          ) : list && list.length === 0 ? (
            <EmptyState icon={ClipboardList} size="compact" title="No prices for this cleaning here" description="You can still add a charge of your own below." />
          ) : (
            <Controller
              control={form.control}
              name="qty"
              render={({ field }) => (
                <ul id="invoice-items-help" className="grid gap-2" aria-label="Price list">
                  {(list ?? []).map((item) => (
                    <ItemRow key={item.id} item={item} qty={field.value[item.id] ?? 0} onChange={(n) => field.onChange({ ...field.value, [item.id]: n })} />
                  ))}
                </ul>
              )}
            />
          )}
          {errors.qty ? <FieldError errors={[errors.qty]} /> : null}
        </fieldset>

        <fieldset className="grid gap-3">
          <legend className="mb-1 text-sm font-medium">Your own charges (optional)</legend>
          {custom.fields.map((f, index) => {
            const e = errors.custom?.[index];
            return (
              <div key={f.id} className="grid gap-3 rounded-xl border border-border bg-card p-3">
                <Field data-invalid={Boolean(e?.description)}>
                  <FieldLabel htmlFor={`custom-${index}-what`}>What is it for?</FieldLabel>
                  <Input id={`custom-${index}-what`} maxLength={200} autoComplete="off" aria-invalid={Boolean(e?.description)} {...form.register(`custom.${index}.description`)} />
                  <FieldError errors={[e?.description]} />
                </Field>
                <div className="flex flex-wrap items-end gap-3">
                  <Field data-invalid={Boolean(e?.price)} className="min-w-36 flex-1">
                    <FieldLabel htmlFor={`custom-${index}-price`}>Price each</FieldLabel>
                    <InputGroup className="h-10">
                      <InputGroupAddon>
                        <InputGroupText>₱</InputGroupText>
                      </InputGroupAddon>
                      <InputGroupInput id={`custom-${index}-price`} inputMode="decimal" autoComplete="off" placeholder="0.00" aria-invalid={Boolean(e?.price)} {...form.register(`custom.${index}.price`)} />
                    </InputGroup>
                    <FieldError errors={[e?.price]} />
                  </Field>
                  <Controller control={form.control} name={`custom.${index}.quantity`} render={({ field }) => <Stepper value={field.value} onChange={(n) => field.onChange(Math.max(1, n))} label={`Quantity of charge ${index + 1}`} />} />
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove charge ${index + 1}`} onClick={() => custom.remove(index)}>
                    <X aria-hidden />
                  </Button>
                </div>
              </div>
            );
          })}
          {custom.fields.length < MAX_CUSTOM ? (
            <Button type="button" variant="outline" className="justify-self-start" onClick={() => custom.append({ description: "", price: "", quantity: 1 })}>
              <Plus aria-hidden />
              Add a charge
            </Button>
          ) : null}
        </fieldset>

        <Field data-invalid={Boolean(errors.discount)}>
          <FieldLabel htmlFor="invoice-discount">Discount (optional)</FieldLabel>
          <InputGroup className="h-10">
            <InputGroupAddon>
              <InputGroupText>₱</InputGroupText>
            </InputGroupAddon>
            <InputGroupInput id="invoice-discount" inputMode="decimal" autoComplete="off" placeholder="0.00" aria-invalid={Boolean(errors.discount)} {...form.register("discount")} />
          </InputGroup>
          <FieldError errors={[errors.discount]} />
        </Field>
        {hasDiscount ? (
          <Field data-invalid={Boolean(errors.discountReason)}>
            <FieldLabel htmlFor="invoice-discount-reason">Why the discount?</FieldLabel>
            <Textarea id="invoice-discount-reason" rows={2} maxLength={QUOTE_DISCOUNT_REASON_MAX} autoComplete="off" placeholder="For example: loyal customer, third clean this year." aria-invalid={Boolean(errors.discountReason)} {...form.register("discountReason")} />
            <FieldDescription>Required with a discount. 3 to 500 characters. Only your team sees it, not the customer.</FieldDescription>
            <FieldError errors={[errors.discountReason]} />
          </Field>
        ) : null}

        {totals ? (
          <dl className="surface-tile grid gap-1.5 p-4" aria-label="Invoice totals" aria-live="polite" data-testid="invoice-totals">
            {[
              ["Subtotal", formatMoney(totals.subtotalMinor), false],
              ...(totals.discountMinor > 0 ? [["Discount", `−${formatMoney(totals.discountMinor)}`, false] as const] : []),
              [`VAT (${totals.vatRateBps / 100}%)`, formatMoney(totals.taxMinor), false],
              ["Total", formatMoney(totals.totalMinor), true],
            ].map(([label, value, strong]) => (
              <div key={String(label)} className={cn("flex items-baseline justify-between gap-4 text-sm", strong && "border-t border-border pt-2 text-base font-medium")}>
                <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
                <dd className="nums">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <p className="-mt-2 text-xs text-muted-foreground">The invoice number is given when you save.</p>
      </FieldGroup>
    </FormSheet>
  );
}
