import { z } from "zod";

/**
 * Owner: backend. The stable `code` of a problem response (RFC 9457 `code` member) added in Phase 3.
 * Clients branch on these, never on the human `detail`. Earlier codes (`validation_failed`, `city_forbidden`, ...) stay as documented.
 */
export const Phase3ProblemCode = z.enum([
  /** 409. The person is busy, on time off or off shift. Carries `conflicts` and `overrideAllowed`; repeat the call with `override.reason` (managers). */
  "schedule_conflict",
  /** 422. The address is outside the city's service area for this service; repeat with `allowOutsideArea: true` (managers). */
  "outside_service_area",
  /** 403. A custom price line or a discount needs a manager. */
  "quote_needs_manager",
  /** 409. The quote is not in a state that allows this (e.g. sending an already sent quote). */
  "quote_invalid_transition",
  /** 409. The quote passed its valid-until date. */
  "quote_expired",
  /** 409. The quote was already answered (accepted or declined) differently. */
  "quote_already_answered",
  /** 409. A booking needs an ACCEPTED quote. */
  "quote_not_accepted",
  /** 409. The quote already has a booking. */
  "booking_exists",
  /** 422. The booking has no service (the quote has no lead): send `serviceId`. */
  "service_required",
  /** 422. A price-list line belongs to a different service than the quote's `serviceId`. */
  "price_item_other_service",
  /** 422. `serviceId` was sent but the quote has no price-list line to carry it (a service is stored through its price items). */
  "quote_service_needs_price_item",
  /** 422. The person to move the job to is already on it, or the person to move it from is not. */
  "reassign_invalid",
  /** 422. A person cannot take this job (not active, wrong city or service, not crew). */
  "crew_not_eligible",
  /** 409. The move is not allowed from the job's current state (one step at a time). */
  "job_invalid_transition",
  /** 403. Only a manager reopens a finished job. */
  "job_reopen_forbidden",
  /** 409. Required checklist items are still open. */
  "job_checklist_incomplete",
  /** 409. The service has a checklist but this job has none. */
  "job_checklist_missing",
  /** 409. The job is finished or cancelled and cannot change. */
  "job_closed",
  /** 422. File type is not on the allow-list (JPEG, PNG, WebP, HEIC). */
  "photo_type_not_allowed",
  /** 422. File is empty or larger than 10 MiB. */
  "photo_too_large",
  /** 409. The upload ticket was already used; a stored photo file can never be replaced. */
  "photo_already_uploaded",
  /** 409. A job holds at most 40 photos. */
  "photo_limit_reached",
  /** 409. No file was found for this photo, or it is not the declared type or size. */
  "photo_not_uploaded",
  /** 503. Photo storage is not reachable. */
  "storage_unavailable",
]);
export type Phase3ProblemCode = z.infer<typeof Phase3ProblemCode>;
