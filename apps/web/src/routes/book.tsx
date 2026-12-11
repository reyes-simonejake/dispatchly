import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarOff, CheckCircle2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { ApiError } from "@/api/client";
import { crm } from "@/api/crm";
import { BookingForm } from "@/api/schemas";
import type { WidgetConfig } from "@/api/types";
import { SelectField } from "@/components/forms/fields";
import { PublicPage } from "@/components/public/public-page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { captureAttribution } from "@/lib/attribution";
import { formatWait } from "@/lib/format";
import { widgetConfig } from "@/lib/widget";

type Values = z.input<typeof BookingForm>;
const FIELDS = ["serviceId", "cityId", "name", "phone", "email", "message"] as const;

/** What to tell a visitor, in their words, for each way sending can fail. */
function bookingProblem(error: Error): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Please try again.";
  if (error.status === 429) {
    // Only promise a time the server gave us.
    const when = error.retryAfterSec ? `Please try again in ${formatWait(error.retryAfterSec)}` : "Please try again later";
    return `You’ve sent a few requests in a short time. ${when}. What you typed is still here.`;
  }
  if (error.status === 404) return "Online booking is switched off right now. Please call us instead.";
  if (error.status === 413) return "Your message is too long. Shorten it and send it again.";
  if (error.status === 400) return "Please check the highlighted fields.";
  return error.message;
}

function Form({ config, onSent }: { config: WidgetConfig; onSent: () => void }) {
  // Read once, from the address the visitor landed on.
  const [attribution] = useState(() => captureAttribution(window.location.search, window.location.href, document.referrer, window.localStorage));
  const form = useForm<Values, unknown, BookingForm>({
    resolver: zodResolver(BookingForm),
    defaultValues: { serviceId: "", cityId: "", name: "", phone: "", email: "", message: "", website: "" },
  });
  const { errors } = form.formState;
  const send = useMutation({
    mutationFn: ({ website, message, email, ...values }: BookingForm) =>
      crm.submitBooking({
        widgetKey: config.widgetKey,
        ...values,
        ...(email ? { email } : {}),
        ...(message ? { message } : {}),
        attribution,
        ...(website ? { website } : {}),
      }),
    onSuccess: onSent,
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      for (const field of FIELDS) {
        const found = error.fields.find((f) => f.path === field);
        if (found) form.setError(field, { message: found.message });
      }
    },
  });
  return (
    <form noValidate onSubmit={form.handleSubmit((v) => send.mutate(v))} className="grid gap-4">
      {send.error ? (
        <p role="alert" className="rounded-xl bg-primary px-3.5 py-2.5 text-sm text-primary-foreground">
          {bookingProblem(send.error)}
        </p>
      ) : null}
      <FieldGroup>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField control={form.control} name="serviceId" label="Type of cleaning" placeholder="Choose one" error={errors.serviceId} options={config.services.map((s) => ({ value: s.id, label: s.name }))} />
          <SelectField control={form.control} name="cityId" label="City" placeholder="Choose your city" error={errors.cityId} options={config.cities.map((c) => ({ value: c.id, label: c.name }))} />
        </div>
        <Field data-invalid={Boolean(errors.name)}>
          <FieldLabel htmlFor="book-name">Your name</FieldLabel>
          <Input id="book-name" autoComplete="name" aria-invalid={Boolean(errors.name)} {...form.register("name")} />
          <FieldError errors={[errors.name]} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.phone)}>
            <FieldLabel htmlFor="book-phone">Mobile number</FieldLabel>
            <Input id="book-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0917 123 4567" aria-invalid={Boolean(errors.phone)} {...form.register("phone")} />
            <FieldError errors={[errors.phone]} />
          </Field>
          <Field data-invalid={Boolean(errors.email)}>
            <FieldLabel htmlFor="book-email">Email (optional)</FieldLabel>
            <Input id="book-email" type="email" autoComplete="email" spellCheck={false} aria-invalid={Boolean(errors.email)} {...form.register("email")} />
            <FieldError errors={[errors.email]} />
          </Field>
        </div>
        <Field data-invalid={Boolean(errors.message)}>
          <FieldLabel htmlFor="book-message">Anything we should know? (optional)</FieldLabel>
          <Textarea id="book-message" rows={3} placeholder="Number of rooms, preferred day, pets…" aria-invalid={Boolean(errors.message)} {...form.register("message")} />
          <FieldError errors={[errors.message]} />
        </Field>
      </FieldGroup>
      {/* Honeypot: off screen and out of the tab order and the accessibility tree. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          Website
          <input type="text" tabIndex={-1} autoComplete="off" {...form.register("website")} />
        </label>
      </div>
      <Button type="submit" size="lg" disabled={send.isPending}>
        {send.isPending ? "Sending…" : "Send my request"}
      </Button>
      <p className="text-xs text-pretty text-muted-foreground">We use these details only to reply about your cleaning, and we note which ad or page brought you here.</p>
    </form>
  );
}

export default function BookRoute() {
  const config = useQuery({ queryKey: ["public", "widget"], queryFn: widgetConfig, staleTime: Infinity });
  const [sent, setSent] = useState(false);
  useEffect(() => {
    document.title = "Book a cleaning · Dispatchly";
    return () => {
      document.title = "Dispatchly";
    };
  }, []);
  return (
    <PublicPage title="Book a cleaning" description="Tell us where and what. Someone from your city replies within 15 minutes in the day. Requests sent at night are answered from 8:00 am.">
      {config.isPending ? (
        <LoadingState rows={4} label="Loading the booking form" />
      ) : config.isError ? (
        <ErrorState error={config.error} what="the booking form" onRetry={() => void config.refetch()} />
      ) : !config.data ? (
        <EmptyState size="panel" icon={CalendarOff} title="Online booking isn’t set up yet" description="Please call or message us, and we’ll book your cleaning for you." />
      ) : sent ? (
        <div role="status">
          <EmptyState
            size="panel"
            icon={CheckCircle2}
            title="Thanks, we have your request"
            description="Someone from your city will call or message you shortly. Keep your phone nearby."
            action={
              <Button variant="outline" onClick={() => setSent(false)}>
                Send another request
              </Button>
            }
          />
        </div>
      ) : (
        <Form config={config.data} onSent={() => setSent(true)} />
      )}
    </PublicPage>
  );
}
