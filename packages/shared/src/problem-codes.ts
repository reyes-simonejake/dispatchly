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

/**
 * Owner: backend. Problem `code`s added in Phase 4 (money). 4a = invoices, 4b = payments and webhooks. Status in front of each.
 * Codes for 4b are listed now so the UI can map them once; the endpoints that send them land in 4b.
 */
export const Phase4ProblemCode = z.enum([
  /** 409. An invoice is made from a DONE (or PAID) job only. */
  "job_not_done",
  /** 409. The job already has an invoice that is not VOID (one live invoice per job). Carries the existing invoice id in `detail`. */
  "job_has_invoice",
  /** 422. The job has no accepted quote, so there are no prices to copy: send `lines` (managers only). */
  "job_has_no_quote",
  /** 422. `lines` were sent for a job that has an accepted quote: the invoice copies the quote, it is never retyped. */
  "invoice_lines_from_quote",
  /** 409. The invoice is no longer a DRAFT: lines, discount and totals are frozen (only payments and status change). */
  "invoice_frozen",
  /** 409. The status change is not allowed from the current status (e.g. sending a VOID invoice). */
  "invoice_invalid_transition",
  /** 409. A VOID needs nothing paid: refund the payments first. */
  "invoice_has_payments",
  /** 409. A payment on the invoice is still being processed (PENDING, e.g. a card deposit): wait until it succeeds or fails, then void. */
  "invoice_has_pending_payment",
  /** 409. The invoice cannot take a payment (DRAFT, VOID, or nothing left to pay). */
  "invoice_not_payable",
  /** 422. The payment is more than what is left to pay. */
  "payment_exceeds_balance",
  /** 422. The refund is more than what is left of the payment. */
  "refund_exceeds_payment",
  /** 409. 4b. The payment was not received, or is already refunded in full: nothing to refund (database backstop). */
  "payment_not_refundable",
  /** 409. 4b. The payment or refund is settled (or already attached to its invoice) and cannot change like that. */
  "payment_state_conflict",
  /** 409. Invoices, lines, payments and refunds are legal records and are never deleted (void the invoice instead). No route deletes one. */
  "legal_record_kept",
  /** 400. 4b. The webhook signature is missing or wrong. No detail is given. */
  "webhook_signature_invalid",
  /** 503. 4b. The payment provider is not reachable or not configured (test keys only). */
  "payments_unavailable",
]);
export type Phase4ProblemCode = z.infer<typeof Phase4ProblemCode>;

/**
 * Owner: backend. Problem `code`s added in Phase 4b (payments, webhooks, reconciliation). Status in front of each. Listed before the
 * endpoints land (see docs/PAYMENTS.md) so the UI can map them once. The 4b codes already in Phase4ProblemCode are not repeated.
 */
export const Phase4bProblemCode = z.enum([
  /** 428. A money-moving POST (pay link, manual payment, refund) needs an `Idempotency-Key` header. */
  "idempotency_key_required",
  /** 422. This `Idempotency-Key` was already used with a different request body. Use a new key for a new request. */
  "idempotency_key_reused",
  /** 422. A manual payment's `receivedAt` is in the future. */
  "received_at_in_future",
  /** 422. A manual payment's `receivedAt` is more than MANUAL_PAYMENT_MAX_AGE_DAYS ago. */
  "received_at_too_old",
  /** 400. Webhook only: the event is signed but does not have the fields we need (API version drift). No detail is given. */
  "webhook_event_unsupported",
  /** 422. More invoices than RECONCILIATION_MAX_INVOICES in the chosen range: pick fewer days or one city. */
  "reconciliation_too_large",
  /** 409. The anomaly was already resolved (it is resolved once, never edited). */
  "anomaly_already_resolved",
]);
export type Phase4bProblemCode = z.infer<typeof Phase4bProblemCode>;

/** Owner: backend. Problem `code`s added in Phase 4c (commission and pay runs, docs/PAYROLL.md). Status in front of each. */
export const Phase4cProblemCode = z.enum([
  /** 422. A rule cannot start or end in the past: finished work keeps its rate. */
  "commission_rule_backdated",
  /** 409. Another rule for the same service and role is in force in that time. End it first. */
  "commission_rule_overlap",
  /** 409. The rule has already ended or was used, and cannot change like that. */
  "commission_rule_locked",
  /** 409. This city already has a draft pay run for another period. Approve it first. Carries `payRunId`. */
  "pay_run_draft_exists",
  /** 422. The period is not a valid half month, or has not ended yet (a draft may be built, not approved). */
  "pay_period_invalid",
  /** 409. The statement is no longer what the approver saw. Reload and check it again. */
  "pay_run_changed",
  /** 409. The statement is not in a state that allows this (e.g. adjusting an approved one). */
  "pay_statement_invalid_transition",
  /** 403. Nobody adjusts, approves or pays their own statement. */
  "pay_statement_own",
  /** 409. A subcontractor's job has no agreed amount and they have no standard rate. */
  "payout_amount_missing",
  /** 409. The agreed amount is already on an approved statement: add an adjustment instead. */
  "payout_locked",
]);
export type Phase4cProblemCode = z.infer<typeof Phase4cProblemCode>;

/** Owner: backend. Phase 5 (docs/INSIGHTS.md section 5). */
export const Phase5ProblemCode = z.enum([
  /** 422. A row names a campaign that does not exist. Nothing was imported; `errors[].path` is e.g. "rows.3.campaign". */
  "campaign_unknown",
  /** 422. A referral, organic or direct campaign cannot have an ad cost. */
  "campaign_not_an_ad",
  /** 422. Too many conversions for one file: pick fewer days. */
  "export_too_large",
]);
export type Phase5ProblemCode = z.infer<typeof Phase5ProblemCode>;
