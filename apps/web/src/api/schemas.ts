import { z } from "zod";

/**
 * Web-local form schema for company settings. Requested as a contract addition
 * in packages/shared (see the Phase 1 frontend report); move it there when it lands.
 */
export const CompanySettingsInput = z.object({
  companyName: z.string().trim().min(2, "Enter at least 2 characters.").max(80, "Keep it under 80 characters."),
  defaultCityId: z.string().min(1, "Choose a default city."),
  leadSlaMinutes: z.coerce
    .number({ invalid_type_error: "Enter a number of minutes." })
    .int("Use whole minutes.")
    .min(1, "The SLA must be at least 1 minute.")
    .max(240, "Keep the SLA at 4 hours or less."),
});
export type CompanySettingsInput = z.infer<typeof CompanySettingsInput>;
