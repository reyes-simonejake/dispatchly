import { zodResolver } from "@hookform/resolvers/zod";
import { ConversionExportQuery, type AdPlatform } from "@dispatchly/shared";
import { useMutation } from "@tanstack/react-query";
import { Download, Send } from "lucide-react";
import { useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { sameSession } from "@/api/client";
import { insights } from "@/api/insights";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { conversionFile } from "@/lib/conversion-csv";
import { downloadCsv } from "@/lib/csv";

const PLATFORMS: Record<AdPlatform, { name: string; help: string }> = {
  GOOGLE_ADS: { name: "Google Ads", help: "In Google Ads, upload it under Goals, Conversions, Uploads. The conversion there must be named “Job completed”." },
  META_ADS: { name: "Facebook and Instagram (Meta)", help: "In Meta Events Manager, upload it as offline events. Each job is sent as a purchase." },
};

function ExportForm({ from, to }: { from: string; to: string }) {
  const form = useForm<ConversionExportQuery>({ resolver: zodResolver(ConversionExportQuery), defaultValues: { platform: "GOOGLE_ADS", from, to } });
  const platform = useWatch({ control: form.control, name: "platform" });
  const download = useMutation({
    mutationFn: async (q: ConversionExportQuery) => {
      const same = sameSession();
      const rows = await insights.conversions(q);
      // Never into the next person's downloads.
      if (rows.length && same()) {
        const file = conversionFile(q.platform, rows);
        downloadCsv(`${q.platform === "GOOGLE_ADS" ? "google-ads" : "meta"}-conversions-${q.from}-to-${q.to}.csv`, file.header, file.rows);
      }
      return { count: rows.length, platform: q.platform };
    },
  });
  const { errors } = form.formState;
  return (
    <form noValidate onSubmit={form.handleSubmit((v) => download.mutate(v))} onChange={() => download.reset()} className="grid gap-4">
      <Field>
        <FieldLabel htmlFor="export-platform">Where the file is going</FieldLabel>
        <Controller
          control={form.control}
          name="platform"
          render={({ field }) => (
            <Select
              value={field.value}
              onValueChange={(v) => {
                download.reset();
                field.onChange(v);
              }}
            >
              <SelectTrigger id="export-platform" className="w-full pointer-coarse:min-h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PLATFORMS).map(([value, p]) => (
                  <SelectItem key={value} value={value}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
        <FieldDescription>{PLATFORMS[platform].help}</FieldDescription>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        {(["from", "to"] as const).map((name) => (
          <Field key={name} data-invalid={Boolean(errors[name])}>
            <FieldLabel htmlFor={`export-${name}`}>{name === "from" ? "Finished from" : "Finished to"}</FieldLabel>
            <Input id={`export-${name}`} type="date" aria-invalid={Boolean(errors[name])} {...form.register(name)} />
            <FieldError errors={[errors[name]]} />
          </Field>
        ))}
      </div>
      <p aria-live="polite" className="text-sm empty:hidden">
        {download.isError
          ? download.error.message
          : download.data
            ? download.data.count === 0
              ? `No paid jobs began with a click on a ${download.data.platform === "GOOGLE_ADS" ? "Google" : "Facebook or Instagram"} ad in these dates, so there is no file.`
              : `Downloaded ${download.data.count} ${download.data.count === 1 ? "job" : "jobs"}.`
            : null}
      </p>
      <DialogFooter>
        <Button type="submit" variant="ink" className="h-10 rounded-full px-4" disabled={download.isPending}>
          <Download aria-hidden />
          {download.isPending ? "Preparing…" : "Download the file"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Owner only: paid jobs that began with an ad click, as the file the ad platform accepts. */
export function ExportDialog({ from, to }: { from: string; to: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-10 rounded-full bg-card px-4">
          <Send aria-hidden />
          Send results to ad platforms
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send results to ad platforms</DialogTitle>
          <DialogDescription>
            A file of paid jobs that began with an ad click, so the ads can look for more people like them. It holds the click, when the job was finished and its value. No names or contact details. Nothing is sent from here.
          </DialogDescription>
        </DialogHeader>
        <ExportForm from={from} to={to} />
      </DialogContent>
    </Dialog>
  );
}
