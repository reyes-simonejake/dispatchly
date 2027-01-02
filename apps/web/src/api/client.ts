import type { LoginResponse } from "@dispatchly/shared";
import { formatWait } from "@/lib/format";
import { PERSONA_HEADER, SCENARIO_HEADER } from "./demo-headers";
import type { MockScenario } from "./types";

/** An HTTP failure with the status kept, so screens can tell 403 from 500. */
export class ApiError extends Error {
  readonly status: number;
  /** The API's problem `code`, e.g. "session_stale", when it sent one. */
  readonly code?: string;
  /** Field problems from a validation failure. */
  readonly fields: Array<{ path: string; message: string }>;
  /** Seconds to wait, when the API said so (429). */
  readonly retryAfterSec?: number;
  /** Extra members of the problem body, e.g. `conflicts` and `overrideAllowed` on a 409 `schedule_conflict`. */
  readonly extra: Readonly<Record<string, unknown>>;
  constructor(status: number, message: string, code?: string, fields: Array<{ path: string; message: string }> = [], retryAfterSec?: number, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.fields = fields;
    this.extra = extra;
    if (code !== undefined) this.code = code;
    if (retryAfterSec !== undefined) this.retryAfterSec = retryAfterSec;
  }
}

export const isSessionEnded = (error: unknown) => error instanceof ApiError && error.status === 401 && (error.code === "token_expired" || error.code === "session_stale");

export const isForbidden = (error: unknown) => error instanceof ApiError && (error.status === 403 || error.status === 401);

const PERSONA_KEY = "dispatchly.persona";
const SCENARIO_KEY = "dispatchly.mock-scenario";
const DEFAULT_PERSONA = "usr-morgan";

function readScenario(): MockScenario {
  const v = localStorage.getItem(SCENARIO_KEY);
  return v === "empty" || v === "error" || v === "slow" ? v : "live";
}

export interface RequestContext {
  personaId: string;
  scenario: MockScenario;
}

/** Demo request context, persisted to localStorage. The demo session changes it through setRequestContext. */
const context: RequestContext = {
  personaId: (typeof localStorage === "undefined" ? null : localStorage.getItem(PERSONA_KEY)) ?? DEFAULT_PERSONA,
  scenario: typeof localStorage === "undefined" ? "live" : readScenario(),
};

export const getRequestContext = (): Readonly<RequestContext> => ({ ...context });

export function setRequestContext(next: Partial<RequestContext>): void {
  // Acting as someone else in the demo counts like signing in as them.
  if (next.personaId !== undefined && next.personaId !== context.personaId) newSession();
  Object.assign(context, next);
  localStorage.setItem(PERSONA_KEY, context.personaId);
  localStorage.setItem(SCENARIO_KEY, context.scenario);
}

/*
 * Which person's session this is, counted (SEC-92). A request belongs to the session it started in: once somebody signs out
 * or somebody else signs in it is aborted, never retried with the other person's token, and its answer is never delivered.
 * Refreshing one person's tokens does not count.
 */
let session = 0;
let sessionOver = new AbortController();
function newSession() {
  session += 1;
  sessionOver.abort();
  sessionOver = new AbortController();
  refreshing = null;
}
const sessionEndedError = () => new DOMException("The person signed in has changed.", "AbortError");

/** For work made of several steps: remember it first, then ask before each step whether the same person is still there. */
export function sameSession(): () => boolean {
  const mine = session;
  return () => mine === session;
}

/*
 * Real sign-in. Both tokens live in memory only: nothing a script can read later is written to
 * localStorage or sessionStorage (security review, "Token storage plan"). The price is that a
 * reload asks you to sign in again; an HttpOnly refresh cookie from the API would lift that.
 * The refresh token is single-use, so refreshes are single-flight.
 */
type Tokens = Pick<LoginResponse, "accessToken" | "refreshToken">;
export type SignOutReason = "expired" | "reused";

let tokens: Tokens | null = null;
let refreshing: Promise<LoginResponse> | null = null;
let signedOutListener: ((reason: SignOutReason) => void) | null = null;

/** Signing in or out. Use this only when the person changes. */
export const setTokens = (next: Tokens | null) => {
  newSession();
  tokens = next ? { accessToken: next.accessToken, refreshToken: next.refreshToken } : null;
};
export const getRefreshToken = () => tokens?.refreshToken ?? null;
export const onSignedOut = (listener: ((reason: SignOutReason) => void) | null) => {
  signedOutListener = listener;
};

const API_URL = import.meta.env.VITE_API_URL;
/** Without VITE_API_URL a real build expects the API proxied under /api; the demo mock uses same-origin paths. */
const BASE_URL = API_URL ?? (__USE_MOCKS__ ? "" : "/api");
/** Contract endpoints (packages/shared). The demo mock serves them under /api/v1 so they never collide with app pages. */
export const contract = (path: string) => (__USE_MOCKS__ ? `/api/v1${path}` : path);

/** Where the API lives, for absolute links the API hands back (a signed upload address, say). */
export const apiUrl = (path: string) => (/^https?:\/\//.test(path) ? path : `${BASE_URL}${path}`);

/** Plain-language messages for the API's stable codes. */
const MESSAGES: Record<string, string> = {
  invalid_credentials: "That email and password don’t match.",
  totp_not_supported: "This account uses a sign-in code, which this screen can’t take yet.",
  too_many_requests: "Too many tries. Please wait a while, then try again.",
  validation_failed: "Please check the highlighted fields.",
  lead_closed: "This inquiry is already closed, so it can’t be changed.",
  lead_unassigned: "Nobody is looking after this inquiry yet. Give it to someone first.",
  assignee_not_eligible: "That person doesn’t cover this city and type of cleaning.",
  same_assignee: "They already look after this one.",
  unknown_city_or_service: "That city or type of cleaning isn’t available right now.",
  customer_not_live: "That record was already merged or removed. Refresh and try again.",
  same_customer: "Pick two different customers.",
  schedule_conflict: "Someone is already busy, away or off shift at that time.",
  outside_service_area: "That address is outside the area we cover for this kind of cleaning.",
  quote_needs_manager: "Only a manager can add a custom price or a discount.",
  discount_reason_required: "Say why the discount was given.",
  discount_reason_without_discount: "A reason only goes with a discount. Enter the discount, or clear the reason.",
  address_not_found: "That address is not one of this customer’s saved addresses.",
  quote_frozen: "A sent quote cannot be edited. Write a new quote.",
  quote_address_needs_manager: "Only a manager can choose the address on a quote.",
  address_required: "This quote has no address yet. Pick a saved address or type one.",
  price_item_other_service: "One of the prices belongs to a different type of cleaning. Remove it, or change the type of cleaning.",
  quote_service_needs_price_item: "Add at least one item from the price list, so the quote knows which cleaning it is for.",
  reassign_invalid: "That change doesn’t fit the job any more. Refresh the calendar and try again.",
  quote_invalid_transition: "This quote can’t be changed any more.",
  quote_expired: "This quote has expired.",
  quote_already_answered: "This quote has already been answered.",
  quote_not_accepted: "The customer has to accept the quote before it can be booked.",
  booking_exists: "This quote is already booked.",
  service_required: "Choose the type of cleaning for this booking.",
  crew_not_eligible: "That person can’t take this job. They may be inactive, in another city or not offer this cleaning.",
  job_invalid_transition: "Jobs move one step at a time: booked, cleaning now, finished.",
  job_reopen_forbidden: "Only a manager can reopen a finished job.",
  job_checklist_incomplete: "Tick every required step on the checklist before finishing.",
  job_checklist_missing: "This job has no checklist yet. Ask your manager to check it.",
  job_closed: "This job is finished or cancelled, so it can’t change.",
  commission_rule_backdated: "A rule can’t start or stop in the past. Choose today or a later date.",
  commission_rule_overlap: "There is already a rule for the same cleaning and role in that time. End that one first, or start later.",
  commission_rule_locked: "This rule has already been used on pay, so only its end date can be set.",
  pay_run_draft_exists: "This city already has a draft pay run. Approve that one first.",
  pay_period_invalid: "That pay period isn’t ready. It can be approved only after it has ended.",
  pay_run_changed: "The total changed while you were looking. Check it again, then approve.",
  pay_statement_invalid_transition: "This pay statement has already moved on. Here is how it stands now.",
  pay_statement_own: "Nobody can change or approve their own pay. Ask someone else to do it.",
  payout_amount_missing: "A job has no agreed amount yet. Set it, then approve.",
  payout_locked: "This amount is on approved pay, so it can’t change. Add an adjustment on their next statement instead.",
  photo_type_not_allowed: "Use a JPEG, PNG, WebP or HEIC photo.",
  photo_too_large: "That photo is too big. Photos can be up to 10 MB.",
  photo_limit_reached: "This job already has 40 photos, the most it can hold.",
  photo_not_uploaded: "The photo didn’t finish uploading. Try it again.",
  campaign_unknown: "Some campaign names in the file aren’t ones we know.",
  campaign_not_an_ad: "Only paid ads can have a cost.",
  export_too_large: "That is too many jobs for one file. Choose a shorter period.",
  storage_unavailable: "Photo storage isn’t reachable right now. Try again in a moment.",
};

async function toError(response: Response): Promise<ApiError> {
  let body: { title?: unknown; detail?: unknown; code?: unknown; errors?: unknown; conflicts?: unknown; overrideAllowed?: unknown; payRunId?: unknown } = {};
  try {
    body = (await response.json()) as typeof body;
  } catch {
    // Body was not JSON; keep the generic message.
  }
  const code = typeof body.code === "string" ? body.code : undefined;
  const fallback =
    response.status >= 500
      ? "Something went wrong on our side."
      : response.status === 404
        ? "We couldn’t find that. It may have been removed, or it belongs to another city."
        : "That didn’t work.";
  // The demo mock writes friendly text in `title`; the real API's title is a bare HTTP phrase, so prefer its detail.
  const said = __USE_MOCKS__ && typeof body.title === "string" ? body.title : typeof body.detail === "string" ? body.detail : undefined;
  const retry = Number(response.headers.get("retry-after"));
  const waited = retry > 0 && code === "too_many_requests" ? `Too many tries. Please try again in ${formatWait(retry)}.` : undefined;
  // SEC-30: the API refuses a NUL character (U+0000) in any text with a 400. Say it in plain words instead of showing the raw message.
  const nul = response.status === 400 && /\bnul\b|\\u0000|null character/i.test(`${typeof body.detail === "string" ? body.detail : ""} ${typeof body.title === "string" ? body.title : ""}`);
  const message = (nul && "Some text has an unusual hidden character that can’t be saved. Remove it, or retype that text, and try again.") || waited || (code && MESSAGES[code]) || (response.status < 500 && response.status !== 404 && said) || (__USE_MOCKS__ && said) || fallback;
  const fields = Array.isArray(body.errors) ? (body.errors as ApiError["fields"]) : [];
  const extra = Array.isArray(body.conflicts) ? { conflicts: body.conflicts, overrideAllowed: body.overrideAllowed === true } : {};
  const payRun = typeof body.payRunId === "string" ? { payRunId: body.payRunId } : {};
  return new ApiError(response.status, message, code, fields, retry > 0 ? retry : undefined, { ...extra, ...payRun });
}

async function send<T>(path: string, init: RequestInit, accessToken: string | null): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  if (init.body) headers.set("content-type", "application/json");
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  // Demo-only: the mock API reads these. They are never sent to a real API.
  if (__USE_MOCKS__) {
    headers.set(PERSONA_HEADER, context.personaId);
    if (context.scenario !== "live") headers.set(SCENARIO_HEADER, context.scenario);
  }

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, { ...init, headers });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "We couldn’t connect. Check your internet connection and try again.");
  }

  if (!response.ok) throw await toError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** Trades the refresh token for a new pair. Concurrent callers share one request. */
export function refreshSession(): Promise<LoginResponse> {
  const current = tokens;
  if (!current) return Promise.reject(new ApiError(401, "Please sign in again.", "refresh_invalid"));
  if (refreshing) return refreshing;
  const started = send<LoginResponse>(contract("/auth/refresh"), { method: "POST", signal: sessionOver.signal, body: JSON.stringify({ refreshToken: current.refreshToken }) }, null)
    .then((next) => {
      // Signing out while a refresh was in flight wins. The same person, so the session is not counted again.
      if (tokens === current) tokens = { accessToken: next.accessToken, refreshToken: next.refreshToken };
      return next;
    })
    .finally(() => {
      if (refreshing === started) refreshing = null;
    });
  refreshing = started;
  return started;
}

function endSession(reason: SignOutReason) {
  if (!tokens) return;
  newSession();
  tokens = null;
  signedOutListener?.(reason);
}

export async function request<T>(path: string, init: RequestInit = {}, { outlivesSession = false } = {}): Promise<T> {
  // Only for a call about the session that just ended, such as telling the API to revoke it.
  if (outlivesSession) return send<T>(path, init, null);
  const same = sameSession();
  const own = { ...init, signal: init.signal ? AbortSignal.any([init.signal, sessionOver.signal]) : sessionOver.signal };
  const attempt = async (accessToken: string | null) => {
    const result = await send<T>(path, own, accessToken);
    if (!same()) throw sessionEndedError();
    return result;
  };
  const used = tokens?.accessToken ?? null;
  try {
    return await attempt(used);
  } catch (error) {
    if (!same()) throw sessionEndedError();
    if (!used || !(error instanceof ApiError) || error.status !== 401) throw error;
    // Expired or session_stale: refresh once (unless someone already did), then try once more.
    if (tokens?.accessToken === used) {
      try {
        await refreshSession();
      } catch (refreshError) {
        if (!same()) throw sessionEndedError();
        // A flaky network or a rate limit is not a sign-out.
        if (refreshError instanceof ApiError && (refreshError.status === 401 || refreshError.status === 400)) {
          endSession(refreshError.code === "refresh_reused" ? "reused" : "expired");
        }
        throw refreshError;
      }
    }
    if (!same()) throw sessionEndedError();
    try {
      return await attempt(tokens?.accessToken ?? null);
    } catch (again) {
      if (!same()) throw sessionEndedError();
      if (again instanceof ApiError && again.status === 401) endSession("expired");
      throw again;
    }
  }
}
