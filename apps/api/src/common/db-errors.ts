/**
 * Maps database failures to HTTP problems. Pure (duck-typed, no Prisma import) so it is unit-testable.
 *
 * Never put the raw database message in a response or a log: Postgres messages can contain row values
 * ("Failing row contains (...)") and Prisma messages contain query arguments, i.e. personal data.
 */

export interface MappedDbError {
  status: number;
  title: string;
  detail: string;
  /** Stable machine-readable reason for clients (constraint name or a named business rule). */
  code: string;
}

interface ErrorLike {
  name?: unknown;
  code?: unknown;
  message?: unknown;
  meta?: Record<string, unknown> | undefined;
}

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** Prisma error codes that stand for a SQLSTATE. */
const PRISMA_TO_SQLSTATE: Record<string, string> = {
  P2002: "23505", // unique
  P2003: "23503", // foreign key
  P2004: "23514", // "A constraint failed on the database"
  P2011: "23502", // not null
};

/** Business-rule triggers in prisma/migrations/*_invariants raise check_violation with these messages. */
const TRIGGER_RULES: Array<{ pattern: RegExp; code: string; detail: string; status?: 409 | 422 }> = [
  { pattern: /phone number is not valid/i, code: "invalid_phone", detail: "Enter a valid phone number.", status: 422 },
  { pattern: /email is not valid/i, code: "invalid_email", detail: "Enter a valid email address.", status: 422 },
  { pattern: /name must be/i, code: "invalid_name", detail: "Enter a name between 1 and 120 characters.", status: 422 },
  { pattern: /message is too long/i, code: "message_too_long", detail: "The message is too long.", status: 422 },
  { pattern: /attribution value|64-character|fingerprint/i, code: "invalid_request", detail: "The request contains a value that is not allowed.", status: 422 },
  { pattern: /first-touch attribution is immutable/i, code: "first_touch_immutable", detail: "A customer's first source cannot be changed." },
  {
    pattern: /incomplete checklist/i,
    code: "job_checklist_incomplete",
    detail: "Complete every checklist item before marking the job done.",
  },
  {
    pattern: /cannot be PAID without a successful payment/i,
    code: "job_payment_missing",
    detail: "A job can only be marked paid after a successful payment is recorded.",
  },
  { pattern: /\bjob [0-9a-f-]+ cannot move from/i, code: "job_invalid_transition", detail: "A job moves one step at a time and cannot go back." },
  { pattern: /\bquote [0-9a-f-]+ cannot move from/i, code: "quote_invalid_transition", detail: "This quote cannot change like that any more." },
  { pattern: /has expired and cannot be accepted/i, code: "quote_expired", detail: "This quote has expired." },
  // quotes_address_guard (20261216000100): the address is another customer's, or deleted. Same answer as an unknown id: never say which.
  { pattern: /address belongs to another customer|cannot use a deleted address/i, code: "address_not_found", detail: "That address is not one of this customer's saved addresses.", status: 422 },
  { pattern: /no longer a draft/i, code: "quote_frozen", detail: "A sent quote cannot be edited. Write a new quote." },
  { pattern: /needs an ACCEPTED quote/i, code: "quote_not_accepted", detail: "Only an accepted quote can be booked." },
  { pattern: /does not match the customer and city/i, code: "quote_mismatch", detail: "The booking does not match its quote.", status: 422 },
  { pattern: /without its checklist/i, code: "job_checklist_missing", detail: "This service needs its checklist before the job can be finished." },
  { pattern: /already has 40 photos/i, code: "photo_limit_reached", detail: "A job can hold at most 40 photos." },
  { pattern: /photo [0-9a-f-]+ is already confirmed/i, code: "photo_already_confirmed", detail: "This photo is already confirmed." },
  {
    pattern: /attribution is immutable/i,
    code: "lead_attribution_immutable",
    detail: "A lead's marketing source cannot be changed after it is created.",
  },
];

/** Declarative CHECKs that get a plain-language code and detail instead of the bare constraint name. */
const CHECK_RULES: Record<string, { code: string; detail: string }> = {
  quotes_discount_reason_shape: { code: "discount_reason_invalid", detail: "Say why the discount was given, in 3 to 500 characters." },
  quotes_discount_reason_required: { code: "discount_reason_required", detail: "Say why the discount was given." },
};

/**
 * Foreign keys whose refusal has a plain meaning for the caller. Matched against the constraint name in the message or meta. `from` is the
 * Prisma model holding the key: Prisma reports a RESTRICT on deleting the parent (SQLSTATE 23001) as the same P2003 with the PARENT's
 * modelName, so another model name there means "still in use", not "unknown reference".
 */
const FK_RULES: Array<{ constraint: string; from: string; code: string; detail: string }> = [
  { constraint: "quotes_addressId_companyId_cityId_fkey", from: "Quote", code: "address_not_found", detail: "That address is not one of this customer's saved addresses." },
];
const STILL_IN_USE: MappedDbError = { status: 409, title: "Conflict", detail: "This record is still in use and cannot be removed.", code: "still_in_use" };

function mentions(e: ErrorLike, needle: string): boolean {
  if (messageOf(e).includes(needle)) return true;
  return Object.values(e.meta ?? {}).some((v) => typeof v === "string" && v.includes(needle));
}

function asErrorLike(err: unknown): ErrorLike | null {
  return typeof err === "object" && err !== null ? (err as ErrorLike) : null;
}

function messageOf(e: ErrorLike): string {
  return typeof e.message === "string" ? e.message : "";
}

/** Finds the Postgres SQLSTATE behind an error from Prisma (any client error class) or a raw pg driver. */
export function extractSqlState(err: unknown): string | undefined {
  const e = asErrorLike(err);
  if (!e) return undefined;
  const code = typeof e.code === "string" ? e.code : undefined;

  // Raw query failures (P2010) and driver adapters carry the SQLSTATE in meta.
  for (const key of ["code", "sqlState"]) {
    const v = e.meta?.[key];
    if (typeof v === "string" && SQLSTATE.test(v)) return v;
  }
  if (code && PRISMA_TO_SQLSTATE[code]) return PRISMA_TO_SQLSTATE[code];
  if (code && SQLSTATE.test(code) && !code.startsWith("P")) return code; // node-postgres style
  // PrismaClientUnknownRequestError: `PostgresError { code: "23514", ... }`
  const m = /code:\s*"?([0-9A-Z]{5})"?/.exec(messageOf(e));
  return m?.[1];
}

function checkConstraintName(message: string): string | undefined {
  // Prisma's Debug-formatted errors escape the quotes (\"name\"); pg driver messages do not.
  return /violates check constraint \\?"([a-z0-9_]+)\\?"/i.exec(message)?.[1];
}

/** Returns the HTTP problem for a database error, or null if it is not a recognised database error (→ 500). */
export function mapDatabaseError(err: unknown): MappedDbError | null {
  const e = asErrorLike(err);
  if (!e) return null;

  if (e.code === "P2025") {
    return { status: 404, title: "Not Found", detail: "The record does not exist or you cannot access it.", code: "not_found" };
  }
  if (e.code === "P2028" || e.code === "P1001" || e.code === "P1008" || e.code === "P1017") {
    return { status: 503, title: "Service Unavailable", detail: "The database is unavailable. Try again shortly.", code: "db_unavailable" };
  }

  const state = extractSqlState(err);
  if (!state) return null;
  const message = messageOf(e);

  switch (state) {
    case "23514": {
      const constraint = checkConstraintName(message);
      if (constraint) {
        // A declarative CHECK: the submitted values are inconsistent (e.g. totals that do not add up).
        const named = CHECK_RULES[constraint];
        return { status: 422, title: "Unprocessable Content", detail: named?.detail ?? "The values break a business rule.", code: named?.code ?? constraint };
      }
      // A trigger: the change is not allowed in the record's current state.
      const rule = TRIGGER_RULES.find((r) => r.pattern.test(message));
      const status = rule?.status ?? 409;
      return {
        status,
        title: status === 422 ? "Unprocessable Content" : "Conflict",
        detail: rule?.detail ?? "This change is not allowed in the record's current state.",
        code: rule?.code ?? "state_conflict",
      };
    }
    case "23P01":
      // exclusion_violation: the double-booking guard. Never echo the message (it names the clash). The services that know the
      // person and the slot answer with `schedule_conflict` plus the conflicts; this is the fallback for any other path.
      return { status: 409, title: "Conflict", detail: "That person is already booked for part of this time. A manager can override with a reason.", code: "schedule_conflict" };
    case "22021": // character_not_in_repertoire: a NUL in text (SEC-30 backstop; the validation pipe refuses most earlier)
    case "22P05": // untranslatable_character
      return { status: 400, title: "Bad Request", detail: "The request contains a character that is not allowed.", code: "validation_failed" };
    case "23505":
      return { status: 409, title: "Conflict", detail: "A record with the same unique value already exists.", code: "unique_violation" };
    case "23503": {
      const fk = FK_RULES.find((r) => mentions(e, r.constraint));
      const model = e.meta?.modelName;
      if (fk && typeof model === "string" && model !== fk.from) return STILL_IN_USE;
      return { status: 422, title: "Unprocessable Content", detail: fk?.detail ?? "A referenced record does not exist.", code: fk?.code ?? "foreign_key_violation" };
    }
    case "23001": // restrict_violation: e.g. hard-deleting an address a quote still points at
      return STILL_IN_USE;
    case "23502":
      return { status: 422, title: "Unprocessable Content", detail: "A required value is missing.", code: "not_null_violation" };
    case "42501":
      if (/only a manager reopens/i.test(message)) {
        return { status: 403, title: "Forbidden", detail: "Only a manager can reopen a finished job.", code: "job_reopen_forbidden" };
      }
      // RLS WITH CHECK failure or a privilege the app role lacks (e.g. updating append-only audit_logs).
      return { status: 403, title: "Forbidden", detail: "You are not allowed to make this change.", code: "forbidden" };
    case "22023": {
      if (/nothing to override/i.test(message)) {
        return { status: 409, title: "Conflict", detail: "There is no conflict to override any more. Try the booking again.", code: "nothing_to_override" };
      }
      const code = /unknown city or service/i.test(message)
        ? "unknown_city_or_service"
        : /pick two different customers/i.test(message)
          ? "same_customer"
          : /both customers must be live/i.test(message)
            ? "customer_not_live"
            : "invalid_request";
      return { status: 422, title: "Unprocessable Content", detail: "The request refers to something that is not available.", code };
    }
    case "P0002":
      return { status: 404, title: "Not Found", detail: "The record does not exist or you cannot access it.", code: "not_found" };
    case "P0429":
      return { status: 429, title: "Too Many Requests", detail: "Too many submissions. Try again later.", code: "too_many_requests" };
    case "40001":
    case "40P01":
      return { status: 503, title: "Service Unavailable", detail: "The request conflicted with another one. Try again.", code: "retry" };
    case "57014":
      return { status: 503, title: "Service Unavailable", detail: "The request took too long. Try again.", code: "timeout" };
    default:
      return null;
  }
}
