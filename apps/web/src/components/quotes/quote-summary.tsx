import { LEGACY_DISCOUNT_REASON, type Quote, QUOTE_DEFAULT_VALID_DAYS } from "@dispatchly/shared";
import { CalendarPlus } from "lucide-react";
import { useId, useState } from "react";
import { Truncate } from "@/components/data-table/cells";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDay, formatMoney } from "@/lib/format";
import { quoteChip, quoteHasLink, quoteLink } from "@/lib/quote-rules";
import { CopyLinkButton } from "./copy-link";
import { QuoteStatusChip } from "./quote-chip";
import { useSendQuote } from "./use-send-quote";

const VALID_DAYS = [7, QUOTE_DEFAULT_VALID_DAYS, 30] as const;

const Row = ({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) => (
  <div className={strong ? "flex justify-between gap-4 border-t border-border pt-2 text-base font-medium" : "flex justify-between gap-4"}>
    <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
    <dd className="nums">{value}</dd>
  </div>
);

/**
 * One saved quote: what is on it, the money exactly as the API worked it out (deposit and balance included), and the next step.
 * A draft is sent from here; a sent or accepted quote shows its customer link to copy; an accepted one can be booked.
 */
export function QuoteSummarySheet({
  open,
  onOpenChange,
  quote,
  onSent,
  onBook,
  heading,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  quote: Quote;
  onSent?: (q: Quote) => void;
  onBook?: (q: Quote) => void;
  heading?: string;
}) {
  const [days, setDays] = useState<number>(QUOTE_DEFAULT_VALID_DAYS);
  const send = useSendQuote(onSent);
  const linkId = useId();
  const chip = quoteChip(quote);
  const hasLink = quoteHasLink(quote) && quote.publicToken !== null;
  const title = heading ?? (chip === "draft" ? "Draft quote" : chip === "sent" ? "Quote sent" : chip === "accepted" ? "Quote accepted" : chip === "declined" ? "Quote declined" : "Quote expired");
  const description =
    chip === "draft"
      ? "It is a draft until you send it. The customer can’t see it yet."
      : chip === "sent"
        ? "Copy the link and send it to the customer. They can accept or decline from it."
        : chip === "accepted"
          ? "The customer said yes. Book the job to put it on the calendar."
          : chip === "declined"
            ? quote.declineReason
              ? `They gave this reason: ${quote.declineReason}`
              : "The customer said no and gave no reason."
            : "The date to answer has passed. Make a new quote if they are still interested.";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="gap-0">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="break-words [overflow-wrap:anywhere]">{description}</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pt-4 pb-6" data-testid="quote-summary">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Truncate className="max-w-[16rem] text-sm font-medium">{quote.customerName}</Truncate>
            <QuoteStatusChip quote={quote} />
          </div>
          {quote.service ? <p className="-mt-2 text-xs text-muted-foreground">{quote.service.name}</p> : null}
          <ul className="grid gap-1.5 text-sm" aria-label="Items on the quote">
            {quote.lines.map((l, i) => (
              <li key={`${l.description}-${i}`} className="flex items-baseline justify-between gap-4">
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {l.qty} × {l.description}
                </span>
                <span className="nums shrink-0">{formatMoney(l.totalMinor)}</span>
              </li>
            ))}
          </ul>
          <dl className="surface-tile grid gap-1.5 p-4 text-sm" data-testid="quote-saved-money">
            <Row label="Subtotal" value={formatMoney(quote.subtotalMinor)} />
            {quote.discountMinor > 0 ? <Row label="Discount" value={formatMoney(-quote.discountMinor)} /> : null}
            <Row label="VAT 12%" value={formatMoney(quote.taxMinor)} />
            <Row label="Total" value={formatMoney(quote.totalMinor)} strong />
            <Row label="Deposit when accepted" value={formatMoney(quote.depositMinor)} />
            <Row label="Balance after the job" value={formatMoney(quote.balanceMinor)} />
          </dl>
          {quote.discountMinor > 0 && quote.discountReason && quote.discountReason !== LEGACY_DISCOUNT_REASON ? (
            <p className="-mt-2 text-xs text-muted-foreground break-words [overflow-wrap:anywhere]" data-testid="quote-discount-reason">
              <span className="font-medium text-foreground">Why the discount:</span> {quote.discountReason}
            </p>
          ) : null}
          {hasLink && quote.publicToken ? (
            <div className="grid gap-2" data-testid="quote-link-panel">
              <label htmlFor={linkId} className="text-sm font-medium">Customer link</label>
              <Input id={linkId} readOnly value={quoteLink(quote.publicToken)} onFocus={(e) => e.currentTarget.select()} className="text-xs" />
              <p className="text-xs text-muted-foreground">
                {quote.validUntil && chip === "sent" ? `Open until ${formatDay(quote.validUntil)}. ` : ""}Anyone with this link can see the quote, so send it only to the customer.
              </p>
              <CopyLinkButton token={quote.publicToken} label="Copy link" variant={chip === "sent" ? "default" : "outline"} size="default" />
            </div>
          ) : chip === "draft" ? (
            <Field>
              <FieldLabel htmlFor="quote-days">How long the customer has to answer</FieldLabel>
              <Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
                <SelectTrigger id="quote-days" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {VALID_DAYS.map((d) => (
                    <SelectItem key={d} value={String(d)}>
                      {d} days
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
        </div>
        <SheetFooter>
          <SheetClose asChild>
            <Button type="button" variant="outline">{chip === "draft" ? "Keep as draft" : "Close"}</Button>
          </SheetClose>
          {chip === "draft" ? (
            <Button type="button" disabled={send.isPending} onClick={() => send.mutate({ quote, validDays: days })}>
              {send.isPending ? "Sending…" : "Send quote"}
            </Button>
          ) : null}
          {chip === "accepted" && onBook ? (
            <Button type="button" onClick={() => onBook(quote)}>
              <CalendarPlus aria-hidden />
              Book this job
            </Button>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
