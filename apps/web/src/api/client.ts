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
  constructor(status: number, message: string, code?: string, fields: Array<{ path: string; message: string }> = [], retryAfterSec?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.fields = fields;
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
  Object.assign(context, next);
  localStorage.setItem(PERSONA_KEY, context.personaId);
  localStorage.setItem(SCENARIO_KEY, context.scenario);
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

export const setTokens = (next: Tokens | null) => {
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
};

async function toError(response: Response): Promise<ApiError> {
  let body: { title?: unknown; detail?: unknown; code?: unknown; errors?: unknown } = {};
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
  const message = waited || (code && MESSAGES[code]) || (response.status < 500 && response.status !== 404 && said) || (__USE_MOCKS__ && said) || fallback;
  const fields = Array.isArray(body.errors) ? (body.errors as ApiError["fields"]) : [];
  return new ApiError(response.status, message, code, fields, retry > 0 ? retry : undefined);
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
  refreshing ??= send<LoginResponse>(contract("/auth/refresh"), { method: "POST", body: JSON.stringify({ refreshToken: current.refreshToken }) }, null)
    .then((next) => {
      // Signing out while a refresh was in flight wins.
      if (tokens === current) setTokens(next);
      return next;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

function endSession(reason: SignOutReason) {
  if (!tokens) return;
  tokens = null;
  signedOutListener?.(reason);
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const used = tokens?.accessToken ?? null;
  try {
    return await send<T>(path, init, used);
  } catch (error) {
    if (!used || !(error instanceof ApiError) || error.status !== 401) throw error;
    // Expired or session_stale: refresh once (unless someone already did), then try once more.
    if (tokens?.accessToken === used) {
      try {
        await refreshSession();
      } catch (refreshError) {
        // A flaky network or a rate limit is not a sign-out.
        if (refreshError instanceof ApiError && (refreshError.status === 401 || refreshError.status === 400)) {
          endSession(refreshError.code === "refresh_reused" ? "reused" : "expired");
        }
        throw refreshError;
      }
    }
    try {
      return await send<T>(path, init, tokens?.accessToken ?? null);
    } catch (again) {
      if (again instanceof ApiError && again.status === 401) endSession("expired");
      throw again;
    }
  }
}
