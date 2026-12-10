import { z } from "zod";
import { IsoDateTime, PageQuery, Uuid } from "./common.js";
import { LeadChannel, LeadStatus } from "./enums.js";
import { Lead, LeadEvent } from "./leads.js";
import { RoutingDecision } from "./routing.js";

/**
 * Owner: backend. Where a lead stands against its first-contact deadline.
 * NONE = no deadline yet (unassigned and not routed) or the lead is closed (BOOKED, LOST).
 * MET = someone made first contact. DUE_SOON = under 5 minutes left. BREACHED = past due, no contact.
 */
export const SlaState = z.enum(["NONE", "ON_TRACK", "DUE_SOON", "BREACHED", "MET"]);
export type SlaState = z.infer<typeof SlaState>;

/** Owner: backend. The first-contact clock of a lead, computed on the server at request time. */
export const LeadSla = z.object({
  state: SlaState,
  dueAt: IsoDateTime.nullable(),
  /** Whole minutes until due (negative once breached). Null when there is no deadline or contact was made. */
  minutesLeft: z.number().int().nullable(),
  /** Latest time the sweeper reassigned or escalated this lead for a missed deadline. */
  breachedAt: IsoDateTime.nullable(),
  /** Minutes from arrival to first contact. Null until contact. */
  firstResponseMinutes: z.number().int().min(0).nullable(),
});
export type LeadSla = z.infer<typeof LeadSla>;

/**
 * Owner: backend. One row of the lead inbox: the `Lead` contract plus the names the screen needs and the SLA
 * clock. `routingExplanation` is the explanation of the latest routing decision. For STAFF it never carries a
 * manager's words: it is the automatic explanation that gave them the lead, else "Assigned to you by a manager".
 */
export const InboxLead = Lead.omit({ events: true }).extend({
  assigneeName: z.string().nullable(),
  serviceName: z.string(),
  cityName: z.string(),
  sla: LeadSla,
  routingExplanation: z.string().nullable(),
  /**
   * The website form linked this lead to a customer by email only (the phone differs): confirm who you are talking
   * to. The API always sends it; optional so existing client fixtures still type-check.
   * A manager clears it with `POST /leads/:id/verify-match`.
   */
  matchUnverified: z.boolean().optional(),
});
export type InboxLead = z.infer<typeof InboxLead>;

/** Owner: backend. A lead with its full timeline and routing log. `message` is what the customer wrote. */
export const LeadDetail = InboxLead.extend({
  message: z.string().nullable(),
  events: z.array(LeadEvent).max(500),
  routing: z.array(RoutingDecision).max(200),
});
export type LeadDetail = z.infer<typeof LeadDetail>;

/** Owner: backend. A comma separated list in a query string, e.g. `status=NEW,ASSIGNED`, validated per item. */
function csv<T extends z.ZodType<string, string>>(item: T) {
  return z
    .string()
    .max(200)
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(item).min(1).max(20));
}

/**
 * Owner: backend. Query of `GET /leads`. Everything is optional.
 * `sla=BREACHED` is what the "overdue" tab uses. `q` matches name, phone or email (case-insensitive, substring).
 * Staff are always limited to their own leads whatever they send; city managers to their cities.
 */
export const LeadListQuery = PageQuery.extend({
  status: csv(LeadStatus).optional(),
  channel: csv(LeadChannel).optional(),
  cityId: Uuid.optional(),
  serviceId: Uuid.optional(),
  assigneeId: Uuid.optional(),
  /** `true` = only unassigned leads. */
  unassigned: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  sla: csv(SlaState).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  createdFrom: IsoDateTime.optional(),
  createdTo: IsoDateTime.optional(),
  /** `newest` = by arrival. `sla` = soonest deadline first, and only leads still awaiting first contact are returned. */
  sort: z.enum(["newest", "sla"]).default("newest"),
});
export type LeadListQuery = z.infer<typeof LeadListQuery>;

/** Owner: backend. Body of `POST /leads/:id/reassign` (manager or admin). The reason is mandatory and audited. */
export const ReassignLeadInput = z.object({
  assigneeId: Uuid,
  reason: z.string().trim().min(3, "Say why in a few words.").max(500),
});
export type ReassignLeadInput = z.infer<typeof ReassignLeadInput>;

/** Owner: backend. Body of `POST /leads/:id/contact`: the assignee (or a manager) made first contact. */
export const RecordContactInput = z.object({
  note: z.string().trim().min(1).max(1000).optional(),
});
export type RecordContactInput = z.infer<typeof RecordContactInput>;
