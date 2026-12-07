import { z } from "zod";
import { IsoDateTime, Uuid } from "./common.js";
import { LeadChannel, LeadStatus } from "./enums.js";

/** Owner: backend. Free-text attribution fields are trimmed and capped so a hostile form cannot store megabytes. */
const attr = (max = 500) => z.string().trim().max(max);

/**
 * Owner: backend. First-touch attribution of a lead. IMMUTABLE once the lead exists (SPEC §6 rule 9; DB trigger).
 * Column mapping: channel→leads.channel, campaign→leads.utmCampaign (utm_campaign as captured; also the join key to
 * campaigns.utmCampaign), gclid, fbclid, utmSource/Medium/Term/Content, landingPage, referrer.
 */
export const LeadSource = z.object({
  channel: LeadChannel,
  campaign: attr(200).optional(),
  gclid: attr(200).optional(),
  fbclid: attr(200).optional(),
  utmSource: attr(200).optional(),
  utmMedium: attr(200).optional(),
  utmTerm: attr(200).optional(),
  utmContent: attr(200).optional(),
  landingPage: attr(2000).optional(),
  referrer: attr(2000).optional(),
});
export type LeadSource = z.infer<typeof LeadSource>;

/** Owner: backend. Kind of a lead timeline entry. */
export const LeadEventKind = z.enum(["ASSIGNED", "REPLIED", "STATUS", "NOTE"]);
export type LeadEventKind = z.infer<typeof LeadEventKind>;

/** Owner: backend. One entry in a lead's timeline, oldest first. `by` is a display name, null for the system. */
export const LeadEvent = z.object({
  id: Uuid,
  kind: LeadEventKind,
  at: IsoDateTime,
  text: z.string(),
  by: z.string().nullable(),
});
export type LeadEvent = z.infer<typeof LeadEvent>;

/**
 * Owner: backend. A lead as the API returns it.
 * `customerName` = leads.name (contact as submitted). `firstReplyAt` = leads.firstContactAt.
 * `slaDueAt` and `assigneeId` are null only while status is NEW (routing sets both in seconds; DB CHECK leads_owner_and_due).
 */
export const Lead = z.object({
  id: Uuid,
  customerName: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  cityId: Uuid,
  serviceId: Uuid,
  customerId: Uuid.nullable(),
  status: LeadStatus,
  source: LeadSource,
  assigneeId: Uuid.nullable(),
  createdAt: IsoDateTime,
  slaDueAt: IsoDateTime.nullable(),
  firstReplyAt: IsoDateTime.nullable(),
  events: z.array(LeadEvent).max(500).optional(),
});
export type Lead = z.infer<typeof Lead>;

/** Owner: backend. Phone as typed: digits, spaces, brackets, dashes, optional leading +. */
export const PhoneInput = z
  .string()
  .trim()
  .min(7, "Enter a phone number with at least 7 digits.")
  .max(32)
  .regex(/^[+\d][\d\s()-]{5,}$/, "Use digits, spaces and an optional leading +.");

/** Owner: backend. Body of `POST /leads` (public form and manual entry). Attribution is captured here and never edited. */
export const CreateLeadInput = z.object({
  name: z.string().trim().min(1).max(120),
  phone: PhoneInput,
  email: z.string().trim().max(254).pipe(z.email()).optional(),
  cityId: Uuid,
  serviceId: Uuid,
  message: z.string().trim().max(2000).optional(),
  source: LeadSource,
});
export type CreateLeadInput = z.infer<typeof CreateLeadInput>;
