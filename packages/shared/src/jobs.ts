import { z } from "zod";
import { IsoDateTime, MAX_PAGE, safeText, Uuid } from "./common.js";
import { BookingStatus, JobStatus, PhotoKind, PhotoStatus } from "./enums.js";
import { NonNegativeMoney } from "./money.js";
import { MAX_JOB_MINUTES, ScheduleOverrideInput } from "./scheduling.js";

/** Owner: backend. Allowed photo types (the database CHECK and the server both enforce this list). */
export const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic"] as const;
export const PhotoMimeType = z.enum(PHOTO_MIME_TYPES);
export type PhotoMimeType = z.infer<typeof PhotoMimeType>;
/** Owner: backend. Largest photo: 10 MiB. */
export const PHOTO_MAX_BYTES = 10_485_760;
/** Owner: backend. A signed photo URL works for at most this long (5 minutes). */
export const PHOTO_URL_TTL_SEC = 300;
/** Owner: backend. Most live photos on one job. */
export const PHOTO_MAX_PER_JOB = 40;

const within12h = (q: { startsAt: string; endsAt: string }) => Date.parse(q.endsAt) - Date.parse(q.startsAt) <= MAX_JOB_MINUTES * 60_000;
const endAfterStart = (q: { startsAt: string; endsAt: string }) => Date.parse(q.endsAt) > Date.parse(q.startsAt);

// ───────────── booking ─────────────

/** Owner: backend. A new customer address, typed in while booking. `postcode` is checked against the city's service area. */
export const NewAddressInput = z.strictObject({
  label: z.string().trim().max(60).optional(),
  line1: z.string().trim().min(1, "Enter the street address.").max(200),
  line2: z.string().trim().max(200).optional(),
  postcode: z.string().trim().min(1, "Enter the postcode.").max(12),
  contactName: z.string().trim().max(120).optional(),
  accessNotes: z.string().trim().max(500).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});
export type NewAddressInput = z.infer<typeof NewAddressInput>;

/**
 * Owner: backend. `POST /bookings` (managers): book an ACCEPTED quote. Creates the booking (CONFIRMED) and its job (SCHEDULED), copies the
 * service's checklist template, assigns `crewUserIds` (first = crew lead) and marks the lead BOOKED, all or nothing.
 * At most one of `addressId` (a saved address of the quote's customer) or `address` (a new one). With neither, the quote's own address is used
 * (422 `address_required` when the quote has none, or it was deleted). `endsAt` defaults to the service's usual duration.
 * Conflicts: 409 `schedule_conflict` unless `override.reason` is sent; an address outside the service area: 422 `outside_service_area` unless `allowOutsideArea`.
 */
export const CreateBookingInput = z
  .strictObject({
    quoteId: Uuid,
    addressId: Uuid.optional(),
    address: NewAddressInput.optional(),
    serviceId: Uuid.optional(),
    startsAt: IsoDateTime,
    endsAt: IsoDateTime.optional(),
    crewUserIds: z.array(Uuid).max(6).default([]),
    allowOutsideArea: z.boolean().default(false),
    override: ScheduleOverrideInput.optional(),
  })
  .refine((b) => b.addressId === undefined || b.address === undefined, { message: "Send addressId or address, not both.", path: ["addressId"] })
  .refine((b) => b.endsAt === undefined || (endAfterStart({ startsAt: b.startsAt, endsAt: b.endsAt }) && within12h({ startsAt: b.startsAt, endsAt: b.endsAt })), {
    message: "The end must be after the start, within 12 hours.",
    path: ["endsAt"],
  })
  .refine((b) => new Set(b.crewUserIds).size === b.crewUserIds.length, { message: "Each person once.", path: ["crewUserIds"] });
export type CreateBookingInput = z.infer<typeof CreateBookingInput>;

// ───────────── jobs (managers) ─────────────

export const JobAssignee = z.object({ userId: Uuid, name: z.string(), kind: z.enum(["STAFF", "SUBCONTRACTOR"]), isLead: z.boolean() });
export type JobAssignee = z.infer<typeof JobAssignee>;

export const JobChecklistItem = z.object({
  id: Uuid,
  label: z.string(),
  sort: z.number().int(),
  required: z.boolean(),
  done: z.boolean(),
  doneAt: IsoDateTime.nullable(),
});
export type JobChecklistItem = z.infer<typeof JobChecklistItem>;

/** Owner: backend. Photo metadata. Never carries the storage key or a URL: ask for a signed URL per photo. */
export const JobPhoto = z.object({
  id: Uuid,
  kind: PhotoKind,
  status: PhotoStatus,
  mimeType: PhotoMimeType,
  sizeBytes: z.number().int().min(1).max(PHOTO_MAX_BYTES),
  caption: z.string().nullable(),
  takenAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
  /** True when the caller uploaded it. */
  mine: z.boolean(),
});
export type JobPhoto = z.infer<typeof JobPhoto>;

export const JobAddress = z.object({
  id: Uuid,
  line1: z.string(),
  line2: z.string().nullable(),
  postcode: z.string(),
  contactName: z.string().nullable(),
  accessNotes: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
});
export type JobAddress = z.infer<typeof JobAddress>;

/** Owner: backend. History of a status change. Managers also see who did it. */
export const JobStatusEvent = z.object({
  id: Uuid,
  from: JobStatus.nullable(),
  to: JobStatus,
  at: IsoDateTime,
  actorName: z.string().nullable(),
});
export type JobStatusEvent = z.infer<typeof JobStatusEvent>;

/** Owner: backend. A job on the calendar or the board (managers). `priceMinor` = the accepted quote total, null when there is none. */
export const JobSummary = z.object({
  id: Uuid,
  reference: z.string(),
  status: JobStatus,
  cityId: Uuid,
  serviceId: Uuid,
  serviceName: z.string(),
  customerId: Uuid,
  customerName: z.string(),
  addressLine: z.string(),
  scheduledStart: IsoDateTime,
  scheduledEnd: IsoDateTime,
  assignees: z.array(JobAssignee).max(20),
  priceMinor: NonNegativeMoney.nullable(),
  checklistDone: z.number().int().min(0),
  checklistTotal: z.number().int().min(0),
});
export type JobSummary = z.infer<typeof JobSummary>;

/** Owner: backend. An override a manager used on this job (who, when, why). */
export const JobOverrideRecord = z.object({ userId: Uuid, userName: z.string(), reason: z.string(), actorName: z.string(), at: IsoDateTime });
export type JobOverrideRecord = z.infer<typeof JobOverrideRecord>;

export const JobDetail = JobSummary.extend({
  bookingId: Uuid.nullable(),
  quoteId: Uuid.nullable(),
  address: JobAddress,
  startedAt: IsoDateTime.nullable(),
  completedAt: IsoDateTime.nullable(),
  onSiteMinutes: z.number().int().min(0).nullable(),
  cancelledAt: IsoDateTime.nullable(),
  cancelReason: z.string().nullable(),
  notes: z.string().nullable(),
  checklist: z.array(JobChecklistItem).max(100),
  photos: z.array(JobPhoto).max(40),
  events: z.array(JobStatusEvent).max(200),
  overrides: z.array(JobOverrideRecord).max(50),
});
export type JobDetail = z.infer<typeof JobDetail>;

/** Owner: backend. `POST /bookings` answer. */
export const BookingResult = z.object({
  bookingId: Uuid,
  status: BookingStatus,
  job: JobDetail,
  /** Plain-language notes, e.g. an address booked outside the service area on purpose. */
  warnings: z.array(z.string().max(300)).max(10),
});
export type BookingResult = z.infer<typeof BookingResult>;

/** Owner: backend. `GET /jobs`. `from` and `to` are the window the job starts in (UTC). */
export const JobListQuery = z.object({
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  cityId: Uuid.optional(),
  status: z
    .string()
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(JobStatus).min(1).max(5))
    .optional(),
  assigneeId: Uuid.optional(),
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
});
export type JobListQuery = z.infer<typeof JobListQuery>;

/** Owner: backend. `POST /jobs/:id/assignments`. `override` is sent on the second try after a 409 `schedule_conflict`. */
export const AssignCrewInput = z.strictObject({ userId: Uuid, isLead: z.boolean().default(false), override: ScheduleOverrideInput.optional() });
export type AssignCrewInput = z.infer<typeof AssignCrewInput>;

/**
 * Owner: backend. `POST /jobs/:id/reassign`: one call that moves a job from one person to another at the SAME time (the calendar drag
 * between lanes). Only `toUserId` is checked (busy, leave, off shift, eligible); `fromUserId` leaves, and `toUserId` takes over the lead
 * flag. `override` is sent on the second try after a 409 `schedule_conflict`, as on assign.
 */
export const ReassignJobInput = z.strictObject({ fromUserId: Uuid, toUserId: Uuid, override: ScheduleOverrideInput.optional() }).refine((v) => v.fromUserId !== v.toUserId, {
  message: "Choose a different person.",
  path: ["toUserId"],
});
export type ReassignJobInput = z.infer<typeof ReassignJobInput>;

/** Owner: backend. `POST /jobs/:id/reschedule`. */
export const RescheduleJobInput = z
  .strictObject({ startsAt: IsoDateTime, endsAt: IsoDateTime, override: ScheduleOverrideInput.optional() })
  .refine(endAfterStart, { message: "The end must be after the start.", path: ["endsAt"] })
  .refine(within12h, { message: "A job is at most 12 hours.", path: ["endsAt"] });
export type RescheduleJobInput = z.infer<typeof RescheduleJobInput>;

/** Owner: backend. `POST /jobs/:id/cancel`. */
export const CancelJobInput = z.strictObject({ reason: safeText().pipe(z.string().trim().min(3, "Say why in at least 3 characters.").max(500)) });
export type CancelJobInput = z.infer<typeof CancelJobInput>;

/** Owner: backend. `POST /jobs/:id/reopen` (managers). Reopening clears the finish time and on-site minutes (the pay basis), so it needs a
 * reason for the audit trail, like cancel (SEC-35). */
export const ReopenJobInput = z.strictObject({
  reason: safeText().pipe(z.string().trim().min(3, "Say why in at least 3 characters.").max(500)),
  /** Optional, managers only. Repeat the SAME request with this after a 409 `schedule_conflict` to reopen anyway (recorded as an OVERRIDE). */
  override: ScheduleOverrideInput.optional(),
});
export type ReopenJobInput = z.infer<typeof ReopenJobInput>;

/** Owner: backend. `POST /jobs/:id/transition` (managers): one step forward. Reopen and cancel have their own routes. */
export const JobTransitionInput = z.strictObject({ to: z.enum(["IN_PROGRESS", "DONE"]) });
export type JobTransitionInput = z.infer<typeof JobTransitionInput>;

// ───────────── crew (STAFF and SUBCONTRACTOR) ─────────────

/**
 * Owner: backend. A job as its crew sees it. `.strict()`: a money field, a customer name, other crew members or an internal id
 * would make serialising FAIL instead of leaking (SPEC 6 rule 6). Site contact = the address contact, not the customer record.
 */
/**
 * Owner: backend. SEC-32: whether the crew may see the site of a job now. `opensAt` = 24 hours before the start; `closesAt` = 48 hours after the job
 * is finished or cancelled, null while the job is open. The numbers come from the database rule; the client must not hardcode them.
 */
export const CrewJobSite = z.strictObject({ visible: z.boolean(), opensAt: IsoDateTime, closesAt: IsoDateTime.nullable() });
export type CrewJobSite = z.infer<typeof CrewJobSite>;

export const CrewJobView = z.strictObject({
  id: Uuid,
  reference: z.string(),
  status: JobStatus,
  serviceName: z.string(),
  scheduledStart: IsoDateTime,
  scheduledEnd: IsoDateTime,
  /** SEC-32: null (never a partial or blank address) while the site is hidden: before `site.opensAt` and after `site.closesAt`. Hidden is still a 200. */
  address: JobAddress.omit({ id: true }).nullable(),
  site: CrewJobSite,
  startedAt: IsoDateTime.nullable(),
  completedAt: IsoDateTime.nullable(),
  onSiteMinutes: z.number().int().min(0).nullable(),
  notes: z.string().nullable(),
  cancelReason: z.string().nullable(),
  checklistDone: z.number().int().min(0),
  checklistTotal: z.number().int().min(0),
  /** Required items still open; the Finish button needs 0. */
  requiredRemaining: z.number().int().min(0),
});
export type CrewJobView = z.infer<typeof CrewJobView>;

export const CrewJobStatusEvent = z.strictObject({ id: Uuid, from: JobStatus.nullable(), to: JobStatus, at: IsoDateTime, byMe: z.boolean() });
export type CrewJobStatusEvent = z.infer<typeof CrewJobStatusEvent>;

export const CrewJobDetail = CrewJobView.extend({
  checklist: z.array(JobChecklistItem).max(100),
  photos: z.array(JobPhoto).max(40),
  events: z.array(CrewJobStatusEvent).max(50),
});
export type CrewJobDetail = z.infer<typeof CrewJobDetail>;

/** Owner: backend. `PATCH /crew/jobs/:id/checklist/:itemId`. */
export const TickChecklistInput = z.strictObject({ done: z.boolean() });
export type TickChecklistInput = z.infer<typeof TickChecklistInput>;

/** Owner: backend. `PUT /crew/jobs/:id/notes`. Empty text clears the note. */
export const JobNotesInput = z.strictObject({ notes: z.string().trim().max(2000) });
export type JobNotesInput = z.infer<typeof JobNotesInput>;

/**
 * Owner: backend. `GET /crew/jobs`: the signed-in person's own jobs starting in a window (default: today). A `from` more than 7 days in the past is
 * 422 `invalid_range` (SEC-32: the crew list is a recent window, not a history).
 */
export const CrewJobsQuery = z.object({ from: IsoDateTime.optional(), to: IsoDateTime.optional() });
export type CrewJobsQuery = z.infer<typeof CrewJobsQuery>;

// ───────────── photos ─────────────

/** Owner: backend. `POST /jobs/:id/photos`: announce one photo. The server picks the storage key; the client never sends one. */
export const CreatePhotoInput = z.strictObject({
  kind: PhotoKind,
  mimeType: PhotoMimeType,
  sizeBytes: z.number().int().min(1, "The file is empty.").max(PHOTO_MAX_BYTES, "Photos can be up to 10 MB."),
  caption: z.string().trim().max(200).optional(),
  takenAt: IsoDateTime.optional(),
});
export type CreatePhotoInput = z.infer<typeof CreatePhotoInput>;

/** Owner: backend. How to send the file: `PUT` the raw bytes to `url` with exactly these headers, before `expiresAt` (at most 5 minutes). */
export const PhotoUploadTicket = z.object({
  photo: JobPhoto,
  upload: z.object({
    method: z.literal("PUT"),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    expiresAt: IsoDateTime,
    maxBytes: z.number().int().min(1).max(PHOTO_MAX_BYTES),
  }),
});
export type PhotoUploadTicket = z.infer<typeof PhotoUploadTicket>;

/** Owner: backend. A short-lived download link for ONE photo. Do not store or log it. */
export const PhotoDownloadUrl = z.object({ url: z.string(), expiresAt: IsoDateTime });
export type PhotoDownloadUrl = z.infer<typeof PhotoDownloadUrl>;
