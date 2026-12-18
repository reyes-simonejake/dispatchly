import { computeQuoteMoney, type CreateQuoteInput, DiscountReason, QUOTE_DISCOUNT_REASON_MAX, type PriceListItem, type Quote } from "@dispatchly/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Minus, Plus, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { ApiError } from "@/api/client";
import { p3 } from "@/api/phase3";
import { queries } from "@/api/queries";
import { Truncate } from "@/components/data-table/cells";
import { SelectField } from "@/components/forms/fields";
import { FormSheet } from "@/components/forms/form-sheet";
import { EmptyState } from "@/components/states/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/format";
import { useLookups } from "@/lib/lookups";
import { invalidate } from "@/lib/optimistic";
import { pesosToMinor } from "@/lib/quote-rules";
import { useScope, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { QuoteSummarySheet } from "./quote-summary";

const QuoteForm = z.object({
  customerId: z.string().min(1, "Choose the customer."),
  serviceId: z.string().min(1, "Choose the type of cleaning."),
  /** How many of each price-list item, by item id. Zero or missing means not on the quote. */
  qty: z.record(z.string(), z.number().int().min(0).max(999)),
  discount: z.string().trim().max(14, "That amount is too long.").refine((v) => pesosToMinor(v) !== null, "Enter pesos and centavos, like 500 or 500.50."),
  /** Only asked for, and only sent, when there is a discount. The contract's own rule: 3 to 500 characters. */
  discountReason: z.string(),
  /** A saved address of the customer. Managers only; empty means the quote has none. */
  addressId: z.string(),
});
type QuoteForm = z.infer<typeof QuoteForm>;

export interface QuoteCustomer {
  id: string;
  name: string;
  cityId: string;
}

/** Said under the reason when the API refuses it. */
const REASON_CODES = new Set(["discount_reason_required", "discount_reason_without_discount"]);
const NO_ADDRESS = "none";

/** 422s from the API about the price list, said in plain words next to the items they are about. */
const PRICE_LIST_CODES = new Set(["price_item_other_service", "quote_service_needs_price_item"]);

export function Stepper({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  const clamp = (n: number) => Math.min(999, Math.max(0, Math.trunc(n)));
  return (
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      <Button type="button" variant="outline" size="icon-sm" className="pointer-coarse:size-11" aria-label={`One fewer, ${label}`} disabled={value <= 0} onClick={() => onChange(clamp(value - 1))}>
        <Minus aria-hidden />
      </Button>
      <Input
        inputMode="numeric"
        aria-label={label}
        value={value === 0 ? "0" : String(value)}
        onChange={(e) => onChange(clamp(Number(e.target.value.replace(/\D/g, "") || 0)))}
        className="h-8 w-12 px-1 text-center nums pointer-coarse:h-11"
      />
      <Button type="button" variant="outline" size="icon-sm" className="pointer-coarse:size-11" aria-label={`One more, ${label}`} disabled={value >= 999} onClick={() => onChange(clamp(value + 1))}>
        <Plus aria-hidden />
      </Button>
    </div>
  );
}

export function ItemRow({ item, qty, onChange }: { item: PriceListItem; qty: number; onChange: (n: number) => void }) {
  return (
    <li className={cn("grid gap-3 rounded-xl border p-3 transition-colors sm:grid-cols-[1fr_auto] sm:items-center", qty > 0 ? "border-foreground bg-accent-soft" : "border-border bg-card")}>
      <div className="grid min-w-0 gap-0.5">
        <span className="text-sm font-medium break-words [overflow-wrap:anywhere]">{item.name}</span>
        <span className="text-xs text-muted-foreground nums">
          {item.sizeLabel ? `${item.sizeLabel} · ` : ""}
          {formatMoney(item.unitPriceMinor)} each
        </span>
      </div>
      <Stepper value={qty} onChange={onChange} label={`Quantity of ${item.name}`} />
    </li>
  );
}

function Totals({ subtotal, discount, tax, total }: { subtotal: number; discount: number; tax: number; total: number }) {
  const row = (label: string, minor: number, strong = false) => (
    <div className={cn("flex items-baseline justify-between gap-4 text-sm", strong && "border-t border-border pt-2 text-base font-medium")}>
      <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd className="nums">{formatMoney(minor)}</dd>
    </div>
  );
  return (
    <dl className="surface-tile grid gap-1.5 p-4" aria-label="Quote totals" aria-live="polite" data-testid="quote-totals">
      {row("Subtotal", subtotal)}
      {discount > 0 ? row("Discount", -discount) : null}
      {row("VAT 12%", tax)}
      {row("Total", total, true)}
    </dl>
  );
}

/**
 * Make a quote: who it is for, the type of cleaning, items from the price list with how many, an optional discount.
 * The totals shown while typing are a preview; the saved quote (and the deposit, which only the server works out) comes back from the API.
 * Step two is the saved draft: send it, then copy the customer link.
 */
export function QuoteSheet({ open, onOpenChange, customer, leadId }: { open: boolean; onOpenChange: (o: boolean) => void; customer?: QuoteCustomer; leadId?: string }) {
  const { persona } = useSession();
  const scope = useScope();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const isManager = persona.role === "ADMIN" || persona.role === "CITY_MANAGER";
  const customers = useQuery({ ...queries.customers(scope), enabled: open && !customer });
  const [created, setCreated] = useState<Quote | null>(null);
  const [priceListProblem, setPriceListProblem] = useState<string | null>(null);

  const form = useForm<QuoteForm>({
    resolver: zodResolver(QuoteForm),
    defaultValues: { customerId: customer?.id ?? "", serviceId: "", qty: {}, discount: "", discountReason: "", addressId: "" },
  });
  const { errors } = form.formState;
  const [customerId, serviceId, qty, discountText] = useWatch({ control: form.control, name: ["customerId", "serviceId", "qty", "discount"] });
  const hasDiscount = (pesosToMinor(discountText) ?? 0) > 0;
  const chosen = customer ?? customers.data?.items.find((c) => c.id === customerId);
  const cityId = chosen?.cityId ?? null;

  // SEC-39: the saved-addresses route is for managers only, so nobody else is asked (or sent) an address.
  const addresses = useQuery({ ...queries.addresses(persona.id, customerId), enabled: open && isManager && Boolean(customerId) });

  const items = useQuery({ ...queries.priceItems(persona.id, { cityId: cityId ?? "", serviceId }), enabled: open && Boolean(cityId && serviceId) });
  const list = items.data;

  const lines = useMemo(() => (list ?? []).flatMap((i) => ((qty[i.id] ?? 0) > 0 ? [{ item: i, qty: qty[i.id] ?? 0 }] : [])), [list, qty]);
  const subtotal = lines.reduce((a, l) => a + l.qty * l.item.unitPriceMinor, 0);
  const typedDiscount = pesosToMinor(discountText) ?? 0;
  const discount = Math.min(typedDiscount, subtotal);
  const money = useMemo(() => computeQuoteMoney({ lines: lines.map((l) => ({ qty: l.qty, unitPriceMinor: l.item.unitPriceMinor })), discountMinor: discount }), [lines, discount]);

  const create = useMutation({
    mutationFn: (v: QuoteForm) => {
      const input: CreateQuoteInput = {
        cityId: cityId ?? "",
        customerId: v.customerId,
        serviceId: v.serviceId,
        lines: lines.map((l) => ({ priceItemId: l.item.id, qty: l.qty })),
        discountMinor: pesosToMinor(v.discount) ?? 0,
        ...(isManager && hasDiscount ? { discountReason: v.discountReason.trim() } : {}),
        ...(isManager && addresses.data?.some((a) => a.id === v.addressId) ? { addressId: v.addressId } : {}),
        ...(leadId ? { leadId } : {}),
      };
      return p3.quotes.create(input);
    },
    onSuccess: (quote) => setCreated(quote),
    onError: (e) => {
      if (e instanceof ApiError && e.code && REASON_CODES.has(e.code)) return form.setError("discountReason", { message: e.message });
      if (e instanceof ApiError && e.code === "address_not_found") return form.setError("addressId", { message: e.message });
      if (e instanceof ApiError && e.code && PRICE_LIST_CODES.has(e.code)) return setPriceListProblem(e.message);
      if (e instanceof ApiError && e.fields.length) {
        for (const f of e.fields) {
          const name = f.path === "discountMinor" ? "discount" : f.path.startsWith("lines") ? "qty" : f.path;
          if (name in form.getValues()) form.setError(name as keyof QuoteForm, { message: f.message });
        }
      }
      setPriceListProblem((p) => p ?? (e instanceof ApiError && e.fields.length ? null : e.message));
    },
    onSettled: () => invalidate(queryClient, persona.id, "quotes"),
  });

  function close(next: boolean) {
    onOpenChange(next);
    if (!next) {
      form.reset({ customerId: customer?.id ?? "", serviceId: "", qty: {}, discount: "", discountReason: "", addressId: "" });
      setCreated(null);
      setPriceListProblem(null);
      create.reset();
    }
  }

  function submit(v: QuoteForm) {
    setPriceListProblem(null);
    if (lines.length === 0) return form.setError("qty", { message: "Add at least one item, with a quantity of 1 or more." });
    if ((pesosToMinor(v.discount) ?? 0) > subtotal) return form.setError("discount", { message: "The discount can’t be more than the items add up to." });
    if (hasDiscount) {
      const reason = DiscountReason.safeParse(v.discountReason);
      if (!reason.success) return form.setError("discountReason", { message: v.discountReason.trim() ? (reason.error.issues[0]?.message ?? "Check the reason.") : "Say why, so the next person knows." });
    }
    create.mutate(v);
  }

  // Step two: the saved draft, then sent with its link.
  if (created) return <QuoteSummarySheet open={open} onOpenChange={close} quote={created} onSent={setCreated} heading={created.status === "DRAFT" ? "Quote saved" : undefined} />;

  const noServices = lk.ready && lk.services.length === 0;
  return (
    <FormSheet
      open={open}
      onOpenChange={close}
      title="New quote"
      description="Pick the cleaning and what it includes. Prices come from your price list and don’t include VAT yet."
      submitLabel="Save quote"
      pending={create.isPending}
      onSubmit={form.handleSubmit(submit)}
    >
      <FieldGroup>
        {customer ? (
          <div className="grid gap-1">
            <span className="text-sm font-medium">Customer</span>
            <Truncate className="text-sm">{customer.name}</Truncate>
          </div>
        ) : customers.isError ? (
          <Alert>
            <TriangleAlert aria-hidden />
            <AlertTitle>We couldn’t load your customers</AlertTitle>
            <AlertDescription>
              {customers.error.message}{" "}
              <button type="button" className="underline underline-offset-4" onClick={() => void customers.refetch()}>Try again</button>
            </AlertDescription>
          </Alert>
        ) : (
          <SelectField
            control={form.control}
            name="customerId"
            label="Customer"
            placeholder={customers.isPending ? "Loading customers…" : "Choose a customer"}
            description={customers.isSuccess && customers.data.items.length === 0 ? "You have no customers yet. Add one in Customers first." : undefined}
            error={errors.customerId}
            options={(customers.data?.items ?? []).map((c) => ({ value: c.id, label: c.name }))}
          />
        )}
        <SelectField
          control={form.control}
          name="serviceId"
          label="Type of cleaning"
          placeholder={noServices ? "No cleanings set up" : "Choose a cleaning"}
          error={errors.serviceId}
          options={lk.services.map((s) => ({ value: s.id, label: s.name }))}
        />
        {priceListProblem ? (
          <Alert data-testid="quote-problem">
            <TriangleAlert aria-hidden />
            <AlertTitle>The quote can’t be saved yet</AlertTitle>
            <AlertDescription>{priceListProblem}</AlertDescription>
          </Alert>
        ) : null}
        <fieldset className="grid gap-2" aria-describedby="quote-items-help">
          <legend className="mb-1 text-sm font-medium">What’s included</legend>
          {!cityId || !serviceId ? (
            <p id="quote-items-help" className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">Choose a customer and a type of cleaning to see your prices.</p>
          ) : items.isPending ? (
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
                <button type="button" className="underline underline-offset-4" onClick={() => void items.refetch()}>Try again</button>
              </AlertDescription>
            </Alert>
          ) : list && list.length === 0 ? (
            <EmptyState icon={ClipboardList} size="compact" title="No prices for this cleaning here" description="Ask an admin to add this cleaning to the price list for this city, or pick another type of cleaning." />
          ) : (
            <Controller
              control={form.control}
              name="qty"
              render={({ field }) => (
                <ul id="quote-items-help" className="grid gap-2" aria-label="Price list">
                  {(list ?? []).map((item) => (
                    <ItemRow key={item.id} item={item} qty={field.value[item.id] ?? 0} onChange={(n) => field.onChange({ ...field.value, [item.id]: n })} />
                  ))}
                </ul>
              )}
            />
          )}
          {errors.qty ? <FieldError errors={[errors.qty]} /> : null}
        </fieldset>
        {isManager ? (
          <div className="grid gap-4">
            <Field data-invalid={Boolean(errors.discount)}>
              <FieldLabel htmlFor="quote-discount">Discount (optional)</FieldLabel>
              <InputGroup className="h-10">
                <InputGroupAddon>
                  <InputGroupText>₱</InputGroupText>
                </InputGroupAddon>
                <InputGroupInput id="quote-discount" inputMode="decimal" autoComplete="off" placeholder="0.00" aria-invalid={Boolean(errors.discount)} {...form.register("discount")} />
              </InputGroup>
              <FieldError errors={[errors.discount]} />
            </Field>
          </div>
        ) : null}
        {isManager && hasDiscount ? (
          <Field data-invalid={Boolean(errors.discountReason)}>
            <FieldLabel htmlFor="quote-discount-reason">Why the discount?</FieldLabel>
            <Textarea id="quote-discount-reason" rows={2} maxLength={QUOTE_DISCOUNT_REASON_MAX} autoComplete="off" placeholder="For example: loyal customer, third clean this year." aria-invalid={Boolean(errors.discountReason)} {...form.register("discountReason")} />
            <FieldDescription>Required with a discount. 3 to 500 characters. Only your team sees it, not the customer.</FieldDescription>
            <FieldError errors={[errors.discountReason]} />
          </Field>
        ) : null}
        {isManager && customerId ? (
          <Field data-invalid={Boolean(errors.addressId)}>
            <FieldLabel htmlFor="quote-address">Address (optional)</FieldLabel>
            {addresses.isError ? (
              <p className="text-xs text-muted-foreground">We couldn’t load their saved addresses. You can choose the address when you book.</p>
            ) : (
              <Controller
                control={form.control}
                name="addressId"
                render={({ field }) => (
                  <Select value={field.value || NO_ADDRESS} onValueChange={(v) => field.onChange(v === NO_ADDRESS ? "" : v)} disabled={addresses.isPending}>
                    <SelectTrigger id="quote-address" className="w-full" aria-invalid={Boolean(errors.addressId)}>
                      <SelectValue placeholder={addresses.isPending ? "Loading addresses…" : "Choose when you book"} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_ADDRESS}>Choose when you book</SelectItem>
                      {(addresses.data ?? []).map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {[a.label, a.line1].filter(Boolean).join(": ")}, {a.postcode}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            )}
            {addresses.isSuccess && addresses.data.length === 0 ? <FieldDescription>This customer has no saved address yet. You can type one when you book.</FieldDescription> : null}
            <FieldError errors={[errors.addressId]} />
          </Field>
        ) : null}
        {lines.length ? <Totals subtotal={money.subtotalMinor} discount={money.discountMinor} tax={money.taxMinor} total={money.totalMinor} /> : null}
        {lines.length ? <p className="-mt-2 text-xs text-muted-foreground">The deposit is worked out when you save.</p> : null}
      </FieldGroup>
    </FormSheet>
  );
}
