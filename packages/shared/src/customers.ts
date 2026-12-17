import { z } from "zod";
import { IsoDateTime, PageQuery, Uuid } from "./common.js";
import { LeadChannel } from "./enums.js";
import { Customer } from "./entities.js";
import { PhoneInput } from "./leads.js";

/** Owner: backend. Marketing source of the customer's EARLIEST lead. Written by the database, never edited. */
export const FirstTouch = z.object({
  at: IsoDateTime,
  leadId: Uuid.nullable(),
  channel: LeadChannel.nullable(),
  campaignId: Uuid.nullable(),
  utmSource: z.string().nullable(),
  utmMedium: z.string().nullable(),
  utmCampaign: z.string().nullable(),
  landingPage: z.string().nullable(),
  referrer: z.string().nullable(),
});
export type FirstTouch = z.infer<typeof FirstTouch>;

/** Owner: backend. A customer with first-touch attribution. Merged (retired) customers are never returned. */
export const CustomerDetail = Customer.extend({
  firstTouch: FirstTouch.nullable(),
  openLeadIds: z.array(Uuid).max(50),
});
export type CustomerDetail = z.infer<typeof CustomerDetail>;

/** Owner: backend. Query of `GET /customers`. `q` matches name, phone or email (substring, case-insensitive). */
export const CustomerListQuery = PageQuery.extend({
  q: z.string().trim().min(1).max(100).optional(),
  cityId: Uuid.optional(),
  tag: z.string().trim().min(1).max(50).optional(),
});
export type CustomerListQuery = z.infer<typeof CustomerListQuery>;

/** Owner: backend. Body of `POST /customers`. The server finds an existing customer by phone, then email, before creating. */
export const CreateCustomerInput = z.object({
  name: z.string().trim().min(1).max(120),
  phone: PhoneInput,
  email: z.string().trim().max(254).pipe(z.email()).optional(),
  cityId: Uuid,
});
export type CreateCustomerInput = z.infer<typeof CreateCustomerInput>;

/**
 * Owner: backend. Response of `POST /customers`: 201 when created, 200 when an existing customer matched
 * (nothing is overwritten). `possibleDuplicateId` is set when the phone matched one customer and the email a
 * different one: offer the merge.
 */
export const FindOrCreateCustomerResult = z.object({
  customer: Customer,
  created: z.boolean(),
  matchedBy: z.enum(["PHONE", "EMAIL"]).nullable(),
  possibleDuplicateId: Uuid.nullable(),
});
export type FindOrCreateCustomerResult = z.infer<typeof FindOrCreateCustomerResult>;

/** Owner: backend. Body of `POST /customers/:id/notes`. */
export const AddCustomerNoteInput = z.object({ body: z.string().trim().min(1).max(4000) });
export type AddCustomerNoteInput = z.infer<typeof AddCustomerNoteInput>;

/** Owner: backend. Body of `POST /customers/merge` (manager or admin). There is no undo. */
export const MergeCustomersInput = z
  .object({
    survivorId: Uuid,
    duplicateId: Uuid,
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .refine((v) => v.survivorId !== v.duplicateId, { message: "Pick two different customers.", path: ["duplicateId"] });
export type MergeCustomersInput = z.infer<typeof MergeCustomersInput>;

/** Owner: backend. Response of `POST /customers/merge`: how many rows moved to the survivor, by kind. */
export const MergeCustomersResult = z.object({
  survivorId: Uuid,
  duplicateId: Uuid,
  moved: z.object({
    leads: z.number().int().min(0),
    quotes: z.number().int().min(0),
    bookings: z.number().int().min(0),
    jobs: z.number().int().min(0),
    invoices: z.number().int().min(0),
    addresses: z.number().int().min(0),
    notes: z.number().int().min(0),
  }),
});
export type MergeCustomersResult = z.infer<typeof MergeCustomersResult>;

/** Owner: backend. What a unified timeline entry is about. */
export const TimelineKind = z.enum(["LEAD_RECEIVED", "LEAD_EVENT", "NOTE", "QUOTE", "BOOKING", "JOB", "INVOICE", "MERGE"]);
export type TimelineKind = z.infer<typeof TimelineKind>;

/**
 * Owner: backend. One entry of a customer's unified timeline, NEWEST first. `ref` points at the record it came
 * from so the UI can link to it. Money is not shown here; open the record. Pay data and other staff's private
 * data never appear.
 */
export const TimelineItem = z.object({
  id: z.string().max(100),
  kind: TimelineKind,
  at: IsoDateTime,
  title: z.string().max(200),
  text: z.string().max(4000).nullable(),
  by: z.string().nullable(),
  ref: z.object({ type: z.enum(["lead", "quote", "booking", "job", "invoice", "customer"]), id: Uuid }).nullable(),
});
export type TimelineItem = z.infer<typeof TimelineItem>;

/**
 * Owner: backend. `GET /customers/:id/addresses`: the customer's saved addresses (newest first), for quotes and bookings. Use `id` as the
 * booking `addressId`. Same fields crew see on a job; nothing else about the customer. Managers and admins only (SEC-39): STAFF and
 * subcontractors get 403 and see a job's site only on the crew job, inside the SEC-32 window.
 */
export const CustomerAddress = z.object({
  id: Uuid,
  cityId: Uuid,
  label: z.string().nullable(),
  line1: z.string(),
  line2: z.string().nullable(),
  postcode: z.string(),
  contactName: z.string().nullable(),
  accessNotes: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
});
export type CustomerAddress = z.infer<typeof CustomerAddress>;
