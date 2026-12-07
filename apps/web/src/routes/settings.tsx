import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Settings } from "lucide-react";
import { useEffect } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { api } from "@/api";
import { queries } from "@/api/queries";
import { CompanySettingsInput } from "@/api/schemas";
import type { City, CompanySettings } from "@/api/types";
import { EmptyState, LoadingState, QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSession } from "@/lib/session";
import { RouteGate, ScreenHeader } from "./route-gate";

// The SLA field is a text input, so the form holds the raw value and Zod coerces it.
type FormInput = z.input<typeof CompanySettingsInput>;

function SettingsForm({ settings, cities }: { settings: CompanySettings; cities: City[] }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const form = useForm<FormInput, unknown, CompanySettingsInput>({
    resolver: zodResolver(CompanySettingsInput),
    defaultValues: {
      companyName: settings.companyName,
      defaultCityId: settings.defaultCityId,
      leadSlaMinutes: settings.leadSlaMinutes,
    },
  });
  const { errors, isDirty } = form.formState;

  // Warn before leaving the page with unsaved changes.
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const save = useMutation({
    mutationFn: api.settings.update,
    onSuccess: (saved) => {
      queryClient.setQueryData(queries.settings(persona.id).queryKey, saved);
      form.reset({ companyName: saved.companyName, defaultCityId: saved.defaultCityId, leadSlaMinutes: saved.leadSlaMinutes });
      toast.success("Settings saved");
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <form noValidate onSubmit={form.handleSubmit((values) => save.mutate(values))} className="surface-card max-w-xl p-5 sm:p-6">
      <FieldGroup>
        <Field data-invalid={Boolean(errors.companyName)}>
          <FieldLabel htmlFor="companyName">Company name</FieldLabel>
          <Input id="companyName" autoComplete="organization" aria-invalid={Boolean(errors.companyName)} {...form.register("companyName")} />
          <FieldDescription>Customers see this on prices, bills and messages.</FieldDescription>
          <FieldError errors={[errors.companyName]} />
        </Field>

        <Field data-invalid={Boolean(errors.defaultCityId)}>
          <FieldLabel htmlFor="defaultCityId">Default city</FieldLabel>
          <Controller
            control={form.control}
            name="defaultCityId"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="defaultCityId" className="w-full" aria-invalid={Boolean(errors.defaultCityId)} onBlur={field.onBlur}>
                  <SelectValue placeholder="Choose a city" />
                </SelectTrigger>
                <SelectContent>
                  {cities.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          <FieldDescription>Used when we can’t tell which city an inquiry is from.</FieldDescription>
          <FieldError errors={[errors.defaultCityId]} />
        </Field>

        <Field data-invalid={Boolean(errors.leadSlaMinutes)}>
          <FieldLabel htmlFor="leadSlaMinutes">Reply-time goal (minutes)</FieldLabel>
          <Input
            id="leadSlaMinutes"
            type="number"
            inputMode="numeric"
            min={1}
            max={240}
            className="w-32"
            aria-invalid={Boolean(errors.leadSlaMinutes)}
            {...form.register("leadSlaMinutes")}
          />
          <FieldDescription>If nobody replies to a new inquiry in this time, it goes to the next free person.</FieldDescription>
          <FieldError errors={[errors.leadSlaMinutes]} />
        </Field>

        <div className="flex items-center gap-2">
          <Button type="submit" className="h-10 rounded-full px-4" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save settings"}
          </Button>
          {isDirty ? (
            <Button type="button" variant="ghost" className="h-10 rounded-full px-4" onClick={() => form.reset()}>
              Discard changes
            </Button>
          ) : null}
        </div>
      </FieldGroup>
    </form>
  );
}

function SettingsScreen() {
  const { persona } = useSession();
  const settings = useQuery(queries.settings(persona.id));
  const reference = useQuery(queries.reference(persona.id));
  return (
    <>
      <ScreenHeader routeId="settings" />
      <QueryView
        query={settings}
        what="your settings"
        loading={<LoadingState rows={3} label="Loading settings" />}
        // Settings always exist once a company does; empty is the "no cities" case below.
        empty={null}
      >
        {(data) =>
          reference.data && reference.data.cities.length === 0 ? (
            <EmptyState icon={Settings} title="Add a city first" description="You need at least one city so inquiries have somewhere to go." />
          ) : reference.data ? (
            <SettingsForm settings={data} cities={reference.data.cities} />
          ) : (
            <LoadingState rows={3} label="Loading cities" />
          )
        }
      </QueryView>
    </>
  );
}

export default function SettingsRoute() {
  return (
    <RouteGate routeId="settings">
      <SettingsScreen />
    </RouteGate>
  );
}
