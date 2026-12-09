import { zodResolver } from "@hookform/resolvers/zod";
import { BellRing, Copy, HandCoins, Link2, Printer, Send } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import type { Invoice } from "@/api/types";
import { AnimatedNumber } from "@/components/common/animated-number";
import { iconButtonClass } from "@/components/common/icon-button";
import { MorphIcon } from "@/components/common/morph-icon";
import { PersonAvatar } from "@/components/common/person-avatar";
import { InvoiceStatusLabel } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDay, formatFull, formatMoney, formatMoneyFit, formatWhen, VAT_RATE } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";
import { useFlash } from "@/lib/use-flash";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { balanceOf, isOutstanding, paidOf, paymentLink } from "./shared";

export interface DetailActions {
  remind: (ids: string[], onDone?: () => void) => void;
  pay: (invoice: Invoice, amountMinor: number, onDone?: () => void) => void;
  send: (id: string) => void;
  preview: (invoice: Invoice) => void;
  pending: boolean;
}

/** Copy to the clipboard with a toast; the icon turns into a check for a moment. */
export function useCopy() {
  const [done, flash] = useFlash();
  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(
      () => {
        flash();
        toast.success(`Copied the ${what}`, { description: text });
      },
      () => toast.error("Your browser didn’t let us copy. Select the text and copy it yourself."),
    );
  return { done, copy };
}

/** Record a payment: all of what's owed or part of it. Amount in pesos, checked against the balance. */
function RecordPayment({ invoice, onPay, pending }: { invoice: Invoice; onPay: DetailActions["pay"]; pending: boolean }) {
  const [open, setOpen] = useState(false);
  const balance = balanceOf(invoice);
  const Schema = z.object({
    amount: z.coerce
      .number({ error: "Enter an amount in pesos, like 1500." })
      .positive("The amount must be more than 0.")
      .max(balance / 100, `They only owe ${formatMoney(balance)}.`),
  });
  type Values = z.infer<typeof Schema>;
  const form = useForm<z.input<typeof Schema>, unknown, Values>({ resolver: zodResolver(Schema), defaultValues: { amount: (balance / 100).toFixed(2) as unknown as number } });
  const { errors } = form.formState;
  const set = (minor: number) => form.setValue("amount", (minor / 100).toFixed(2) as unknown as number, { shouldValidate: true });
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) form.reset({ amount: (balance / 100).toFixed(2) as unknown as number });
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" disabled={pending} className="active:scale-[0.98]">
          <HandCoins aria-hidden />
          Record payment
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <PopoverHeader>
          <PopoverTitle>Record a payment</PopoverTitle>
          <PopoverDescription className="nums">{invoice.customerName} still owes {formatMoney(balance)}.</PopoverDescription>
        </PopoverHeader>
        <form
          noValidate
          className="grid gap-3"
          onSubmit={form.handleSubmit(({ amount }) => onPay(invoice, Math.round(amount * 100), () => setOpen(false)))}
        >
          <div className="flex gap-2" role="group" aria-label="Quick amounts">
            <Button type="button" variant="secondary" size="sm" onClick={() => set(balance)}>
              All of it
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => set(Math.round(balance / 2))}>
              Half
            </Button>
          </div>
          <Field data-invalid={Boolean(errors.amount)}>
            <FieldLabel htmlFor={`pay-${invoice.id}`}>Amount paid (₱)</FieldLabel>
            <Input id={`pay-${invoice.id}`} inputMode="decimal" autoFocus aria-invalid={Boolean(errors.amount)} {...form.register("amount")} />
            <FieldError errors={[errors.amount]} />
          </Field>
          <Button type="submit" disabled={pending}>
            Save payment
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function ReminderButton({ invoice, actions }: { invoice: Invoice; actions: DetailActions }) {
  const [done, flash] = useFlash(2200);
  return (
    <Button disabled={actions.pending || done} onClick={() => actions.remind([invoice.id], flash)} className="min-w-40 transition-[background-color,scale] active:scale-[0.98]">
      <MorphIcon icon={BellRing} done={done} />
      {done ? "Reminder sent" : "Send reminder"}
    </Button>
  );
}

export function InvoiceDetailBody({ invoice, lk, actions, inSheet = false }: { invoice: Invoice; lk: Lookups; actions: DetailActions; inSheet?: boolean }) {
  const subtotal = Math.round(invoice.totalMinor / (1 + VAT_RATE));
  const vat = invoice.totalMinor - subtotal;
  const paid = paidOf(invoice);
  const numberCopy = useCopy();
  const linkCopy = useCopy();
  const tiles = [
    { label: "Cleaning work and supplies", minor: subtotal },
    { label: `VAT at ${Math.round(VAT_RATE * 100)}%`, minor: vat },
    { label: invoice.jobReference ? `From job ${invoice.jobReference}` : "Manual invoice", minor: invoice.totalMinor },
  ];
  const icon = iconButtonClass("md", "bg-card text-foreground hover:bg-accent active:scale-[0.96]");
  return (
    <div className="flex h-full flex-col gap-4">
      <div className={cn("flex flex-wrap items-start justify-between gap-4", inSheet && "hidden")}>
        <div className="grid gap-1">
          <span className="text-sm text-muted-foreground">Invoice</span>
          <div className="flex items-center gap-3">
            <span className="text-[2rem] leading-none tracking-[-0.02em] nums"># {invoice.number}</span>
            <InvoiceStatusLabel status={invoice.status} />
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <PersonAvatar name={invoice.customerName} size="lg" />
          <span className="grid min-w-0 leading-tight">
            <span className="truncate text-sm font-medium">{invoice.customerName}</span>
            <span className="truncate text-xs text-muted-foreground">Customer in {lk.city(invoice.cityId)}</span>
          </span>
        </div>
      </div>
      <div className="@container grid gap-2">
        <div className="grid gap-2 @md:grid-cols-3">
          {tiles.map((t) => (
            <div key={t.label} className="flex min-h-24 min-w-0 flex-col justify-between gap-3 rounded-xl bg-muted p-4">
              <span title={formatMoney(t.minor)} className="truncate text-xl nums">{formatMoneyFit(t.minor)}</span>
              <span className="truncate text-xs text-muted-foreground">{t.label}</span>
            </div>
          ))}
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        {[
          { label: "Sent", value: formatDay(invoice.issuedAt) },
          { label: "Due", value: formatDay(invoice.dueAt) },
          {
            label: invoice.status === "PAID" ? "Paid" : "Last reminder",
            value: invoice.status === "PAID" ? formatDay(invoice.paidAt ?? invoice.dueAt) : invoice.lastReminderAt ? formatDay(invoice.lastReminderAt) : "None sent",
          },
        ].map((d) => (
          <div key={d.label} className="grid gap-0.5 px-1">
            <dt className="text-xs text-muted-foreground">{d.label}</dt>
            <dd className="nums">{d.value}</dd>
          </div>
        ))}
      </dl>
      <InvoiceActivity invoice={invoice} />
      <div className="mt-auto grid gap-4 rounded-xl bg-muted p-4">
        <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
          {[
            { label: "Total", minor: invoice.totalMinor },
            { label: "Paid so far", minor: paid },
            { label: "Still to pay", minor: balanceOf(invoice) },
          ].map((t) => (
            <div key={t.label} className="grid gap-0.5">
              <span className="text-xs text-muted-foreground">{t.label}</span>
              <AnimatedNumber value={t.minor} format={(n) => formatMoneyFit(Math.round(n))} className="text-base nums" />
            </div>
          ))}
          {paid > 0 && paid < invoice.totalMinor ? (
            <span role="img" aria-label={`${Math.round((paid / invoice.totalMinor) * 100)}% paid`} className="mb-2 h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-foreground/10">
              <span className="block h-full rounded-full bg-foreground transition-[width] duration-500 ease-(--ease-out-soft)" style={{ width: `${(paid / invoice.totalMinor) * 100}%` }} />
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label={`Copy ${invoice.number}`} onClick={() => void numberCopy.copy(invoice.number, "invoice number")} className={icon}>
                <MorphIcon icon={Copy} done={numberCopy.done} />
              </button>
            </TooltipTrigger>
            <TooltipContent>Copy the invoice number</TooltipContent>
          </Tooltip>
          {invoice.status !== "DRAFT" ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" aria-label="Copy the payment link" onClick={() => void linkCopy.copy(paymentLink(invoice), "payment link")} className={icon}>
                  <MorphIcon icon={Link2} done={linkCopy.done} />
                </button>
              </TooltipTrigger>
              <TooltipContent>Copy the payment link to send by text or chat</TooltipContent>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label="Preview and print" onClick={() => actions.preview(invoice)} className={icon}>
                <Printer aria-hidden />
              </button>
            </TooltipTrigger>
            <TooltipContent>See it as the customer does, and print it</TooltipContent>
          </Tooltip>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {isOutstanding(invoice) ? <RecordPayment invoice={invoice} onPay={actions.pay} pending={actions.pending} /> : null}
            {invoice.status === "DRAFT" ? (
              <Button disabled={actions.pending} onClick={() => actions.send(invoice.id)} className="active:scale-[0.98]">
                <Send aria-hidden />
                Send invoice
              </Button>
            ) : isOutstanding(invoice) ? (
              <ReminderButton invoice={invoice} actions={actions} />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Relative time ("Yesterday, 9:29 PM") with the full timestamp on hover and focus. */
function WhenText({ iso }: { iso: string }) {
  const now = useNow();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={iso} tabIndex={0} className="shrink-0 rounded text-xs whitespace-nowrap text-muted-foreground outline-none nums focus-visible:ring-3 focus-visible:ring-ring/50">
          {formatWhen(iso, now)}
        </time>
      </TooltipTrigger>
      <TooltipContent side="top">{formatFull(iso)}</TooltipContent>
    </Tooltip>
  );
}

/** What happened to this invoice, newest last. A real API would return an event log. */
function InvoiceActivity({ invoice }: { invoice: Invoice }) {
  const events: Array<{ at: string; label: string; key: boolean }> = [];
  if (invoice.jobReference) events.push({ at: invoice.issuedAt, label: `Created from job ${invoice.jobReference}`, key: false });
  if (invoice.status !== "DRAFT") events.push({ at: invoice.issuedAt, label: `Sent to ${invoice.customerName}`, key: false });
  if (invoice.status === "OVERDUE" || (invoice.paidAt && invoice.paidAt > invoice.dueAt)) events.push({ at: invoice.dueAt, label: "Payment became late", key: invoice.status === "OVERDUE" });
  if (invoice.lastReminderAt) events.push({ at: invoice.lastReminderAt, label: "Reminder sent", key: false });
  if (invoice.status !== "PAID" && (invoice.paidMinor ?? 0) > 0) events.push({ at: invoice.lastReminderAt ?? invoice.issuedAt, label: `Part paid: ${formatMoney(invoice.paidMinor ?? 0)}`, key: false });
  if (invoice.paidAt) events.push({ at: invoice.paidAt, label: "Paid in full", key: false });
  if (events.length === 0) events.push({ at: invoice.issuedAt, label: "Written but not sent yet", key: false });
  events.sort((a, b) => a.at.localeCompare(b.at));
  return (
    <section aria-label="Activity" className="grid gap-3 px-1">
      <h3 className="text-sm text-muted-foreground">Activity</h3>
      <ol className="relative grid gap-3 before:absolute before:top-1.5 before:bottom-1.5 before:left-[3px] before:w-px before:bg-border">
        {events.map((e) => (
          <li key={`${e.label}-${e.at}`} className="relative flex items-baseline justify-between gap-4 pl-5 text-sm animate-in fade-in-0 duration-300">
            <span aria-hidden className={cn("absolute top-1 left-[-2px] rounded-full", e.key ? "dot-accent size-[11px]" : "top-1.5 left-0 size-[7px] bg-foreground")} />
            <span className={cn(e.key && "font-medium")}>{e.label}</span>
            <WhenText iso={e.at} />
          </li>
        ))}
      </ol>
    </section>
  );
}
