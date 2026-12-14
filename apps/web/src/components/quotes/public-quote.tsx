import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, CircleCheck, CircleSlash, FileQuestion, Hourglass } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { useParams } from "react-router";
import { AcceptQuoteInput, DeclineQuoteInput, type PublicQuote } from "@dispatchly/shared";
import { ApiError } from "@/api/client";
import { p3 } from "@/api/phase3";
import { queries } from "@/api/queries";
import { PublicPage } from "@/components/public/public-page";
import { EmptyState, ErrorState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatDay, formatMoney } from "@/lib/format";
import { quoteView } from "@/lib/quote-view";

/** A secret link must not be indexed, and must not leak in a Referer header. */
function useSecretPage() {
  useEffect(() => {
    const meta = [
      Object.assign(document.createElement("meta"), { name: "robots", content: "noindex, nofollow" }),
      Object.assign(document.createElement("meta"), { name: "referrer", content: "no-referrer" }),
    ];
    for (const m of meta) document.head.append(m);
    const title = document.title;
    document.title = "Your quote";
    return () => {
      for (const m of meta) m.remove();
      document.title = title;
    };
  }, []);
}

function daysLeft(iso: string | null, now = Date.now()) {
  return iso ? Math.max(0, Math.ceil((Date.parse(iso) - now) / 86_400_000)) : null;
}

function Money({ label, value, strong = false }: { label: ReactNode; value: number; strong?: boolean }) {
  return (
    <div className={strong ? "flex items-baseline justify-between gap-4 text-lg font-medium" : "flex items-baseline justify-between gap-4 text-sm"}>
      <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd className="nums whitespace-nowrap">{formatMoney(value)}</dd>
    </div>
  );
}

function Lines({ quote }: { quote: PublicQuote }) {
  return (
    <section aria-label="What is included" className="grid gap-4">
      <ul className="grid divide-y divide-border rounded-2xl bg-muted/60 px-4">
        {quote.lines.map((l, i) => (
          <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 py-3">
            <span className="text-sm font-medium break-words [overflow-wrap:anywhere]">{l.description}</span>
            <span className="text-sm nums whitespace-nowrap">{formatMoney(l.totalMinor)}</span>
            <span className="text-xs text-muted-foreground nums">
              {l.qty} × {formatMoney(l.unitPriceMinor)}
            </span>
          </li>
        ))}
      </ul>
      <dl className="grid gap-1.5 px-1">
        <Money label="Subtotal" value={quote.subtotalMinor} />
        {quote.discountMinor > 0 ? <Money label="Discount" value={-quote.discountMinor} /> : null}
        <Money label={`VAT (${quote.vatRateBps / 100}%)`} value={quote.taxMinor} />
        <div className="mt-1 border-t border-border pt-2">
          <Money label="Total" value={quote.totalMinor} strong />
        </div>
      </dl>
      <div className="grid gap-1 rounded-2xl bg-accent-soft p-4 text-sm">
        <p className="font-medium">
          Deposit to confirm your booking: <span className="nums">{formatMoney(quote.depositMinor)}</span>
        </p>
        <p className="text-muted-foreground">
          The rest, <span className="nums">{formatMoney(quote.balanceMinor)}</span>, is paid after the cleaning.
        </p>
      </div>
    </section>
  );
}

function AcceptForm({ token, onChanged }: { token: string; onChanged: () => void }) {
  const form = useForm<AcceptQuoteInput>({ resolver: zodResolver(AcceptQuoteInput), defaultValues: { name: "" } });
  const [declining, setDeclining] = useState(false);
  const accept = useMutation({
    mutationFn: (v: AcceptQuoteInput) => p3.publicQuote.accept(token, v),
    onSuccess: onChanged,
    onError: (e) => {
      if (e instanceof ApiError && (e.code === "quote_expired" || e.code === "quote_already_answered")) return onChanged();
      form.setError("name", { message: e.message });
    },
  });
  const err = form.formState.errors.name;
  return (
    <>
      <form onSubmit={form.handleSubmit((v) => accept.mutate(v))} noValidate className="grid gap-4" aria-label="Accept this quote">
        <Field data-invalid={Boolean(err)}>
          <FieldLabel htmlFor="accept-name">Your full name</FieldLabel>
          <Input id="accept-name" autoComplete="name" maxLength={120} aria-invalid={Boolean(err)} className="h-12 text-base" {...form.register("name")} />
          <FieldDescription>Typing your name is how you accept. It is saved with the date.</FieldDescription>
          <FieldError errors={[err]} />
        </Field>
        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          <Button type="submit" size="lg" className="h-12 rounded-full text-base" disabled={accept.isPending}>
            {accept.isPending ? "Accepting…" : "Accept this quote"}
          </Button>
          <Button type="button" variant="outline" size="lg" className="h-12 rounded-full text-base" onClick={() => setDeclining(true)}>
            Decline
          </Button>
        </div>
      </form>
      <DeclineDialog token={token} open={declining} onOpenChange={setDeclining} onChanged={onChanged} />
    </>
  );
}

function DeclineDialog({ token, open, onOpenChange, onChanged }: { token: string; open: boolean; onOpenChange: (o: boolean) => void; onChanged: () => void }) {
  const form = useForm<DeclineQuoteInput>({ resolver: zodResolver(DeclineQuoteInput), defaultValues: { reason: "" } });
  const decline = useMutation({
    mutationFn: (v: DeclineQuoteInput) => p3.publicQuote.decline(token, v.reason ? v : {}),
    onSuccess: () => (onOpenChange(false), onChanged()),
    onError: (e) => {
      if (e instanceof ApiError && (e.code === "quote_expired" || e.code === "quote_already_answered")) return (onOpenChange(false), onChanged());
      form.setError("reason", { message: e.message });
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Decline this quote?</DialogTitle>
          <DialogDescription>You can tell us why, if you like. It helps us make a better offer next time.</DialogDescription>
        </DialogHeader>
        <form id="decline-form" noValidate onSubmit={form.handleSubmit((v) => decline.mutate(v))}>
          <Field data-invalid={Boolean(form.formState.errors.reason)}>
            <FieldLabel htmlFor="decline-reason">Reason (optional)</FieldLabel>
            <Textarea id="decline-reason" rows={3} maxLength={500} {...form.register("reason")} />
            <FieldError errors={[form.formState.errors.reason]} />
          </Field>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Go back
          </Button>
          <Button type="submit" form="decline-form" disabled={decline.isPending}>
            {decline.isPending ? "Declining…" : "Yes, decline"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PublicQuotePage() {
  useSecretPage();
  const { token = "" } = useParams();
  const queryClient = useQueryClient();
  const query = useQuery(queries.publicQuote(token));
  const refresh = () => void queryClient.invalidateQueries({ queryKey: queries.publicQuote(token).queryKey });

  if (query.isPending) {
    return (
      <PublicPage wide title="Your quote" description="Loading your quote…">
        <div role="status" className="grid gap-3">
          <span className="sr-only">Loading your quote…</span>
          <Skeleton className="h-16 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
          <Skeleton className="h-12 rounded-full" />
        </div>
      </PublicPage>
    );
  }
  if (query.isError) {
    const notFound = query.error instanceof ApiError && (query.error.status === 404 || query.error.status === 400);
    return (
      <PublicPage wide title={notFound ? "We can’t find this quote" : "Your quote"} description={notFound ? "The link may have a typo, or the quote was withdrawn." : "Something stopped us from showing it."}>
        {notFound ? (
          <EmptyState icon={FileQuestion} size="compact" title="Check the link you were sent" description="Open it again from the message or email. If it still doesn’t work, ask the company that sent it for a new link." />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} what="your quote" />
        )}
      </PublicPage>
    );
  }
  const q = query.data;
  const view = quoteView(q);
  const left = daysLeft(q.validUntil);
  const intro: Record<typeof view, string> = {
    open: `Hi ${q.customerFirstName}, here is what ${q.companyName} will do and what it costs. Accept it below, or decline if it is not for you.`,
    accepted: `Thank you, ${q.customerFirstName}. You accepted this quote.`,
    declined: `You declined this quote, ${q.customerFirstName}.`,
    expired: `This quote from ${q.companyName} has expired.`,
    withdrawn: "This quote is not available.",
  };
  return (
    <PublicPage wide title={`Quote from ${q.companyName}`} description={intro[view]}>
      {view === "open" && q.validUntil ? (
        <p className="inline-flex items-center gap-2 self-start rounded-full bg-muted px-3 py-1.5 text-sm" data-testid="valid-until">
          <CalendarClock aria-hidden className="size-4" />
          <span>
            Valid until <span className="nums">{formatDay(q.validUntil)}</span>
            {left !== null && left <= 7 ? <span className="font-medium"> ({left === 0 ? "ends today" : `${left} ${left === 1 ? "day" : "days"} left`})</span> : null}
          </span>
        </p>
      ) : null}
      {view === "accepted" ? (
        <div role="status" className="flex items-start gap-3 rounded-2xl bg-primary p-4 text-primary-foreground" data-testid="state-accepted">
          <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0" />
          <p className="text-sm">
            <span className="font-medium">Accepted{q.acceptedAt ? ` on ${formatDay(q.acceptedAt)}` : ""}.</span> {q.companyName} will contact you to set the date and time.
          </p>
        </div>
      ) : null}
      {view === "declined" ? (
        <div role="status" className="flex items-start gap-3 rounded-2xl bg-muted p-4" data-testid="state-declined">
          <CircleSlash aria-hidden className="mt-0.5 size-5 shrink-0" />
          <p className="text-sm">
            <span className="font-medium">Declined{q.declinedAt ? ` on ${formatDay(q.declinedAt)}` : ""}.</span> If you change your mind, ask {q.companyName} for a new quote.
          </p>
        </div>
      ) : null}
      {view === "expired" ? (
        <div role="status" className="flex items-start gap-3 rounded-2xl bg-muted p-4" data-testid="state-expired">
          <Hourglass aria-hidden className="mt-0.5 size-5 shrink-0" />
          <p className="text-sm">
            <span className="font-medium">This quote ran out{q.validUntil ? ` on ${formatDay(q.validUntil)}` : ""}.</span> Prices may have changed. Ask {q.companyName} for a new one and it can be accepted here.
          </p>
        </div>
      ) : null}
      {view === "withdrawn" ? null : <Lines quote={q} />}
      {view === "open" ? <AcceptForm token={token} onChanged={refresh} /> : null}
    </PublicPage>
  );
}
