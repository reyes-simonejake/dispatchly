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

const phone = z
  .string()
  .trim()
  .min(7, "Enter a phone number with at least 7 digits.")
  .regex(/^[+\d][\d\s()-]{5,}$/, "Use digits, spaces and an optional leading +.");
const optionalEmail = z
  .string()
  .trim()
  .email("Enter an email like name@example.com, or leave it empty.")
  .or(z.literal(""))
  .transform((v) => (v === "" ? undefined : v));

/**
 * Add-lead form. Narrows the contract's CreateLeadInput (packages/shared) to what a
 * person types: the source is always a manual entry (DIRECT) with an optional note.
 */
export const AddLeadForm = z.object({
  name: z.string().trim().min(2, "Enter the customer's name."),
  phone,
  email: optionalEmail,
  cityId: z.string().min(1, "Choose a city."),
  serviceId: z.string().min(1, "Choose a service."),
  channel: z.enum(["GOOGLE_ADS", "META_ADS", "ORGANIC", "REFERRAL", "DIRECT"]),
});
export type AddLeadForm = z.infer<typeof AddLeadForm>;

export const NewJobForm = z.object({
  customerName: z.string().trim().min(2, "Enter the customer's name."),
  address: z.string().trim().min(4, "Enter the street address."),
  cityId: z.string().min(1, "Choose a city."),
  serviceId: z.string().min(1, "Choose a service."),
  assigneeId: z.string().min(1, "Choose who does the job."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date."),
  time: z.string().regex(/^\d{2}:\d{2}$/, "Choose a start time."),
  price: z.coerce
    .number({ invalid_type_error: "Enter a price in pesos, like 2450." })
    .positive("The price must be more than 0.")
    .max(50_000, "Jobs over ₱50,000 need a quote first."),
});
export type NewJobForm = z.infer<typeof NewJobForm>;

export const CreateInvoiceForm = z.object({
  customerName: z.string().trim().min(2, "Enter who the invoice is for."),
  cityId: z.string().min(1, "Choose a city."),
  amount: z.coerce
    .number({ invalid_type_error: "Enter an amount in pesos, like 3500." })
    .positive("The amount must be more than 0.")
    .max(250_000, "For more than ₱250,000, split it into smaller invoices."),
  termsDays: z.coerce.number().int().min(0).max(60),
  sendNow: z.boolean(),
});
export type CreateInvoiceForm = z.infer<typeof CreateInvoiceForm>;

export const AddCustomerForm = z.object({
  name: z.string().trim().min(2, "Enter the customer's name."),
  phone,
  email: optionalEmail,
  cityId: z.string().min(1, "Choose a city."),
});
export type AddCustomerForm = z.infer<typeof AddCustomerForm>;

export const AddStaffForm = z.object({
  name: z.string().trim().min(2, "Enter their name."),
  phone,
  kind: z.enum(["STAFF", "SUBCONTRACTOR"]),
  cityId: z.string().min(1, "Choose a city."),
  serviceIds: z.array(z.string()).min(1, "Choose at least one service they cover."),
  weeklyHours: z.coerce.number().min(1, "Enter weekly hours.").max(60, "60 hours a week is the limit."),
});
export type AddStaffForm = z.infer<typeof AddStaffForm>;

/** Wire payloads for the mock/real API (money already in minor units). */
/** Calendar quick-create: time and cleaner come from the slot you clicked. */
export const QuickJobForm = NewJobForm.pick({ customerName: true, address: true, serviceId: true, price: true });
export type QuickJobForm = z.infer<typeof QuickJobForm>;

export type CreateJobInput = Omit<NewJobForm, "date" | "time" | "price"> & { startsAt: string; priceMinor: number; endsAt?: string };
export type CreateInvoiceInput = { customerName: string; cityId: string; totalMinor: number; termsDays: number; send: boolean };
