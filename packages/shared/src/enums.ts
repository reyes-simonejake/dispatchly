import { z } from "zod";

/**
 * Enums. Each one mirrors a Postgres enum in prisma/schema.prisma value for value.
 * enums.test.ts pins the exact lists; if the DB enum changes, that test and this file change together.
 */

/** Owner: backend. DB enum "Role". The four login roles. SYSTEM is deliberately NOT here (see SessionRole). */
export const Role = z.enum(["ADMIN", "CITY_MANAGER", "STAFF", "SUBCONTRACTOR"]);
export type Role = z.infer<typeof Role>;

/**
 * Owner: backend. Value written to the Postgres session variable `app.role`.
 * SYSTEM is for trusted server work only (webhooks, queue workers, public lead intake).
 * Never parse a client value with this schema: client-facing input uses `Role`.
 */
export const SessionRole = z.enum([...Role.options, "SYSTEM"]);
export type SessionRole = z.infer<typeof SessionRole>;

/** Owner: backend. DB enum "LeadStatus". */
export const LeadStatus = z.enum(["NEW", "ASSIGNED", "CONTACTED", "QUOTED", "BOOKED", "LOST"]);
export type LeadStatus = z.infer<typeof LeadStatus>;

/** Owner: backend. DB enum "JobStatus". Kanban order: SCHEDULED, IN_PROGRESS, DONE, PAID (plus CANCELLED). */
export const JobStatus = z.enum(["SCHEDULED", "IN_PROGRESS", "DONE", "PAID", "CANCELLED"]);
export type JobStatus = z.infer<typeof JobStatus>;

/** Owner: backend. DB enum "LeadChannel" (first-touch marketing channel of a lead or campaign). */
export const LeadChannel = z.enum(["GOOGLE_ADS", "META_ADS", "ORGANIC", "REFERRAL", "DIRECT"]);
export type LeadChannel = z.infer<typeof LeadChannel>;

/** Owner: backend. DB enum "QuoteStatus". */
export const QuoteStatus = z.enum(["DRAFT", "SENT", "ACCEPTED", "DECLINED", "EXPIRED"]);
export type QuoteStatus = z.infer<typeof QuoteStatus>;

/** Owner: backend. DB enum "BookingStatus". */
export const BookingStatus = z.enum(["PENDING", "CONFIRMED", "CANCELLED"]);
export type BookingStatus = z.infer<typeof BookingStatus>;

/** Owner: backend. DB enum "Recurrence". */
export const Recurrence = z.enum(["NONE", "WEEKLY", "FORTNIGHTLY", "MONTHLY"]);
export type Recurrence = z.infer<typeof Recurrence>;

/**
 * Owner: backend. DB enum "InvoiceStatus" (stored state).
 * "Overdue" is NOT a stored status: it is derived (see `isInvoiceOverdue` in invoice.ts) and sent as `Invoice.isOverdue`.
 */
export const InvoiceStatus = z.enum(["DRAFT", "SENT", "PART_PAID", "PAID", "VOID"]);
export type InvoiceStatus = z.infer<typeof InvoiceStatus>;

/** Owner: backend. DB enum "PaymentStatus". */
export const PaymentStatus = z.enum(["PENDING", "SUCCEEDED", "FAILED", "REFUNDED"]);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

/** Owner: backend. DB enum "PaymentMethod". */
export const PaymentMethod = z.enum(["CARD", "BANK_TRANSFER", "CASH", "OTHER"]);
export type PaymentMethod = z.infer<typeof PaymentMethod>;

/**
 * Owner: backend. PROPOSED DB enum "PaymentKind" (Phase 4a, see handoffs/2026-12-18-backend-to-db-phase4a.md; the db migration adds it).
 * DEPOSIT = taken when the quote was accepted, before the invoice existed: linked to the quote and carried onto the invoice when it is
 * generated. PAYMENT = paid against an invoice.
 */
export const PaymentKind = z.enum(["DEPOSIT", "PAYMENT"]);
export type PaymentKind = z.infer<typeof PaymentKind>;

/** Owner: backend. PROPOSED DB enum "RefundKind" (Phase 4a contract, used from 4b). CHARGEBACK = the card holder's bank took the money back. */
export const RefundKind = z.enum(["REFUND", "CHARGEBACK"]);
export type RefundKind = z.infer<typeof RefundKind>;

/** Owner: backend. PROPOSED DB enum "RefundStatus" (Phase 4a contract, used from 4b). Only SUCCEEDED refunds reduce what was paid. */
export const RefundStatus = z.enum(["PENDING", "SUCCEEDED", "FAILED"]);
export type RefundStatus = z.infer<typeof RefundStatus>;

/** Owner: backend. DB enum "PayStatus" (Phase 4c). State of one person's pay statement; a run's state is derived from its statements. */
export const PayStatus = z.enum(["DRAFT", "APPROVED", "PAID"]);
export type PayStatus = z.infer<typeof PayStatus>;

/** Owner: backend. DB enum "PayLineKind" (Phase 4c). ADJUSTMENT is typed by a person; every other kind is computed. */
export const PayLineKind = z.enum(["COMMISSION", "REFUND_DEDUCTION", "SUBCONTRACTOR_PAYOUT", "CORRECTION", "ADJUSTMENT", "BROUGHT_FORWARD"]);
export type PayLineKind = z.infer<typeof PayLineKind>;

/** Owner: backend. DB enum "PayType" (how a staff member or subcontractor is paid). */
export const PayType = z.enum(["HOURLY", "SALARY", "PER_JOB"]);
export type PayType = z.infer<typeof PayType>;

/** Owner: backend. DB enum "PriceItemKind". */
export const PriceItemKind = z.enum(["BASE", "EXTRA", "ADDON"]);
export type PriceItemKind = z.infer<typeof PriceItemKind>;

/** Owner: backend. DB enum "CommissionKind". */
export const CommissionKind = z.enum(["PERCENT", "FLAT", "TIERED"]);
export type CommissionKind = z.infer<typeof CommissionKind>;

/** Owner: backend. DB enum "AuditAction". */
export const AuditAction = z.enum(["CREATE", "UPDATE", "DELETE", "LOGIN", "OVERRIDE"]);
export type AuditAction = z.infer<typeof AuditAction>;

/** Owner: backend. DB enum "MessageKind" (why a message in the sent-messages log was sent). */
export const MessageKind = z.enum([
  "LEAD_ASSIGNED",
  "LEAD_REASSIGNED",
  "SLA_BREACH_ALERT",
  "FIRST_RESPONSE",
  "QUOTE_SENT",
  "BOOKING_CONFIRMED",
  "JOB_REMINDER",
  "JOB_ASSIGNED",
  "JOB_COMPLETE",
  "INVOICE_SENT",
  "PAYMENT_REMINDER",
  "PAYMENT_RECEIVED",
  "REVIEW_REQUEST",
  "MANUAL",
]);
export type MessageKind = z.infer<typeof MessageKind>;

/** Owner: backend. DB enum "MessageChannel". */
export const MessageChannel = z.enum(["EMAIL", "SMS", "IN_APP"]);
export type MessageChannel = z.infer<typeof MessageChannel>;

/** Owner: backend. DB enum "MessageStatus". */
export const MessageStatus = z.enum(["SENT", "DELIVERED", "FAILED", "SKIPPED"]);
export type MessageStatus = z.infer<typeof MessageStatus>;

/** Owner: backend. DB enum "TimeOffKind". */
export const TimeOffKind = z.enum(["VACATION", "SICK", "PERSONAL", "OTHER"]);
export type TimeOffKind = z.infer<typeof TimeOffKind>;

/** Owner: backend. DB enum "TimeOffStatus". */
export const TimeOffStatus = z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"]);
export type TimeOffStatus = z.infer<typeof TimeOffStatus>;

/** Owner: backend. DB enum "PhotoKind" (before or after the clean). */
export const PhotoKind = z.enum(["BEFORE", "AFTER"]);
export type PhotoKind = z.infer<typeof PhotoKind>;

/** Owner: backend. DB enum "PhotoStatus": PENDING = upload URL issued, READY = the stored file was checked. */
export const PhotoStatus = z.enum(["PENDING", "READY"]);
export type PhotoStatus = z.infer<typeof PhotoStatus>;

/**
 * Owner: backend. What a schedule check can report (text in the database, not an enum).
 * DOUBLE_BOOKED = another job (plus the city's travel buffer) overlaps; TIME_OFF = approved time off; OUTSIDE_HOURS = outside working hours.
 */
export const ScheduleCheckKind = z.enum(["DOUBLE_BOOKED", "TIME_OFF", "OUTSIDE_HOURS"]);
export type ScheduleCheckKind = z.infer<typeof ScheduleCheckKind>;
