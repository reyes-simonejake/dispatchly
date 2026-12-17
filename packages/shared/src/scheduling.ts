import { z } from "zod";
import { IsoDateTime, ProblemDetails, safeText, Uuid } from "./common.js";
import { ScheduleCheckKind } from "./enums.js";

/** Owner: backend. Longest single job the API schedules, in minutes (12 hours). */
export const MAX_JOB_MINUTES = 12 * 60;

/** Owner: backend. Why a manager overrides a scheduling conflict. 5 to 500 characters (the database enforces the same). */
export const ScheduleOverrideInput = z.strictObject({
  reason: safeText().pipe(z.string().trim().min(5, "Say why in at least 5 characters.").max(500, "Keep the reason under 500 characters.")),
});
export type ScheduleOverrideInput = z.infer<typeof ScheduleOverrideInput>;

/**
 * Owner: backend. One reason a person cannot take a time slot. `refId` is the clashing job or time-off id, or null (off-shift, or a job in a
 * city the caller cannot see: then only the times are shown).
 */
export const ScheduleConflict = z.object({
  userId: Uuid,
  userName: z.string(),
  kind: ScheduleCheckKind,
  refId: Uuid.nullable(),
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
});
export type ScheduleConflict = z.infer<typeof ScheduleConflict>;

/**
 * Owner: backend. The body of a 409 `schedule_conflict`. `overrideAllowed` is true for ADMIN and CITY_MANAGER: repeat the SAME request
 * with `override: { reason }`. The override is recorded and audited (OVERRIDE), single-use and covers only this person and slot.
 */
export const ScheduleConflictProblem = ProblemDetails.extend({
  status: z.literal(409),
  code: z.literal("schedule_conflict"),
  conflicts: z.array(ScheduleConflict).min(1).max(100),
  overrideAllowed: z.boolean(),
});
export type ScheduleConflictProblem = z.infer<typeof ScheduleConflictProblem>;

/** Owner: backend. `GET /schedule/check` (managers). `userIds` is a comma-separated list of 1 to 20 people. */
export const ScheduleCheckQuery = z
  .object({
    cityId: Uuid,
    userIds: z
      .string()
      .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
      .pipe(z.array(Uuid).min(1).max(20)),
    startsAt: IsoDateTime,
    endsAt: IsoDateTime,
    excludeJobId: Uuid.optional(),
    serviceId: Uuid.optional(),
    postcode: z.string().trim().min(1).max(12).optional(),
  })
  .refine((q) => Date.parse(q.endsAt) > Date.parse(q.startsAt), { message: "The end must be after the start.", path: ["endsAt"] })
  .refine((q) => Date.parse(q.endsAt) - Date.parse(q.startsAt) <= MAX_JOB_MINUTES * 60_000, { message: "A job is at most 12 hours.", path: ["endsAt"] });
export type ScheduleCheckQuery = z.infer<typeof ScheduleCheckQuery>;

/** Owner: backend. Answer of `GET /schedule/check`. `outsideServiceArea` is null when no service and postcode were sent. */
export const ScheduleCheckResult = z.object({
  free: z.array(Uuid).max(20),
  conflicts: z.array(ScheduleConflict).max(100),
  outsideServiceArea: z.boolean().nullable(),
  /** The travel buffer (minutes) the city keeps after every job. */
  travelBufferMin: z.number().int().min(0).max(240),
});
export type ScheduleCheckResult = z.infer<typeof ScheduleCheckResult>;

/** Owner: backend. `GET /schedule/crew-suggestions` (managers): who should take this slot. */
export const CrewSuggestionQuery = z
  .object({
    cityId: Uuid,
    serviceId: Uuid,
    startsAt: IsoDateTime,
    endsAt: IsoDateTime,
    addressId: Uuid.optional(),
    excludeJobId: Uuid.optional(),
    limit: z.coerce.number().int().min(1).max(20).default(8),
  })
  .refine((q) => Date.parse(q.endsAt) > Date.parse(q.startsAt), { message: "The end must be after the start.", path: ["endsAt"] })
  .refine((q) => Date.parse(q.endsAt) - Date.parse(q.startsAt) <= MAX_JOB_MINUTES * 60_000, { message: "A job is at most 12 hours.", path: ["endsAt"] });
export type CrewSuggestionQuery = z.infer<typeof CrewSuggestionQuery>;

/** Owner: backend. One suggested person. The list is ranked best first; the manager confirms. No pay, phone or e-mail. */
export const CrewSuggestion = z.object({
  rank: z.number().int().min(1),
  userId: Uuid,
  name: z.string(),
  kind: z.enum(["STAFF", "SUBCONTRACTOR"]),
  isFree: z.boolean(),
  /** Why the person is not free (empty when free). */
  conflicts: z.array(ScheduleCheckKind).max(3),
  distanceKm: z.number().min(0).nullable(),
  rating: z.number().min(1).max(5).nullable(),
  ratingCount: z.number().int().min(0),
  jobsThatDay: z.number().int().min(0),
  /** A plain-language reason, e.g. "Free at that time. 2.4 km from the previous job. Rated 4.8 (31 reviews). No other job that day." */
  explanation: z.string().max(500),
});
export type CrewSuggestion = z.infer<typeof CrewSuggestion>;
