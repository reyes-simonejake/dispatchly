import { z } from "zod";

/**
 * THE CONTRACT. Frontend, Backend and QA all depend on this file.
 * Change it only through a handoff (see docs/WORKFLOW.md), never silently.
 */

export const Role = z.enum(["ADMIN", "CITY_MANAGER", "STAFF", "SUBCONTRACTOR"]);
export type Role = z.infer<typeof Role>;

export const LeadStatus = z.enum(["NEW", "ASSIGNED", "CONTACTED", "QUOTED", "BOOKED", "LOST"]);
export type LeadStatus = z.infer<typeof LeadStatus>;

export const JobStatus = z.enum(["SCHEDULED", "IN_PROGRESS", "DONE", "PAID", "CANCELLED"]);
export type JobStatus = z.infer<typeof JobStatus>;

export const LeadSource = z.object({
  channel: z.enum(["GOOGLE_ADS", "META_ADS", "ORGANIC", "REFERRAL", "DIRECT"]),
  campaign: z.string().optional(),
  gclid: z.string().optional(),
  fbclid: z.string().optional(),
  landingPage: z.string().optional(),
});
export type LeadSource = z.infer<typeof LeadSource>;

/** Money is always integer minor units (cents/pence). Never floats. */
export const Money = z.number().int();
export type Money = z.infer<typeof Money>;

export const CreateLeadInput = z.object({
  name: z.string().min(1),
  phone: z.string().min(5),
  email: z.string().email().optional(),
  cityId: z.string(),
  serviceId: z.string(),
  source: LeadSource,
});
export type CreateLeadInput = z.infer<typeof CreateLeadInput>;
