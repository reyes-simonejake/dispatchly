import { zodResolver } from "@hookform/resolvers/zod";
import { InsightQuery } from "@dispatchly/shared";
import { CalendarRange } from "lucide-react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { SegmentTabs } from "@/components/data-table/toolbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PERIOD_OPTIONS, type PeriodRange } from "@/lib/insight-period";
import { useLookups } from "@/lib/lookups";
import type { InsightFilters } from "@/lib/use-insight-filters";

const ALL = "all";

function Pick({ label, value, all, options, onChange }: { label: string; value: string | null; all: string; options: Array<{ id: string; name: string }>; onChange: (id: string | null) => void }) {
  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? null : v)}>
      <SelectTrigger aria-label={label} className="min-w-0 flex-1 rounded-full bg-card sm:w-44 sm:flex-none pointer-coarse:min-h-11">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{all}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const Dates = z.object({ from: z.string(), to: z.string() }).superRefine((v, ctx) => {
  if (!v.from || !v.to) return void ctx.addIssue({ code: "custom", path: [v.from ? "to" : "from"], message: "Choose both days." });
  const checked = InsightQuery.safeParse(v);
  for (const issue of checked.success ? [] : checked.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
});

function DateRangeForm({ from, to, onApply }: { from: string; to: string; onApply: (from: string, to: string) => void }) {
  const form = useForm<z.infer<typeof Dates>>({ resolver: zodResolver(Dates), defaultValues: { from, to } });
  useEffect(() => form.reset({ from, to }), [form, from, to]);
  const error = form.formState.errors.from?.message ?? form.formState.errors.to?.message;
  return (
    <form onSubmit={form.handleSubmit((v) => onApply(v.from, v.to))} noValidate className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap sm:justify-end">
      {(["from", "to"] as const).map((name) => (
        <label key={name} className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          {name === "from" ? "First day" : "Last day"}
          <Input type="date" className="w-full rounded-full bg-card text-foreground sm:w-40" aria-invalid={Boolean(form.formState.errors[name])} aria-describedby={error ? "date-error" : undefined} {...form.register(name)} />
        </label>
      ))}
      <Button type="submit" variant="ink" className="col-span-2 h-9 rounded-full px-4 pointer-coarse:h-11">
        <CalendarRange aria-hidden />
        Show these dates
      </Button>
      {error ? (
        <p id="date-error" role="alert" className="col-span-2 text-xs font-medium sm:basis-full sm:text-right">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** City, service and period. Each screen shows only the filters that change its numbers. */
export function FilterBar({ filters, service = true, period = true }: { filters: InsightFilters; service?: boolean; period?: boolean }) {
  const lk = useLookups();
  return (
    <div className="grid min-w-0 gap-2 max-sm:w-full">
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">
        {filters.canPickCity || service ? (
          <div className="flex min-w-0 gap-2 max-sm:w-full">
            {filters.canPickCity ? <Pick label="City" all="All cities" value={filters.cityId} options={lk.cities} onChange={filters.setCity} /> : null}
            {service ? <Pick label="Service" all="All services" value={filters.serviceId} options={lk.services} onChange={filters.setService} /> : null}
          </div>
        ) : null}
        {period ? <SegmentTabs label="Show numbers for" value={filters.period.range} onChange={(v) => filters.setRange(v as PeriodRange)} segments={PERIOD_OPTIONS} className="bg-card max-sm:w-full" /> : null}
      </div>
      {period && filters.period.range === "custom" ? <DateRangeForm from={filters.period.from} to={filters.period.to} onApply={filters.setDates} /> : null}
    </div>
  );
}
