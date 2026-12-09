import { PERSONA_HEADER, SCENARIO_HEADER } from "./demo-headers";
import type { MockScenario } from "./types";

/** An HTTP failure with the status kept, so screens can tell 403 from 500. */
export class ApiError extends Error {
  readonly status: number;
  /** The API's problem `code`, e.g. "session_stale", when it sent one. */
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

/**
 * 401 with token_expired or session_stale (role, cities or active state changed after sign-in):
 * the token is no good and must not be retried. There is no refresh token until Phase 2, so the
 * user signs in again.
 */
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

/**
 * Demo request context, persisted to localStorage. The session provider changes
 * it through setRequestContext. Real auth replaces the persona with a token later.
 */
const context: RequestContext = {
  personaId: localStorage.getItem(PERSONA_KEY) ?? DEFAULT_PERSONA,
  scenario: readScenario(),
};

export const getRequestContext = (): Readonly<RequestContext> => ({ ...context });

export function setRequestContext(next: Partial<RequestContext>): void {
  Object.assign(context, next);
  localStorage.setItem(PERSONA_KEY, context.personaId);
  localStorage.setItem(SCENARIO_KEY, context.scenario);
}

const BASE_URL = import.meta.env.VITE_API_URL ?? "";

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  if (init.body) headers.set("content-type", "application/json");
  // Demo-only: the mock API reads these. They are never sent to a real API.
  if (__USE_MOCKS__) {
    headers.set(PERSONA_HEADER, context.personaId);
    if (context.scenario !== "live") headers.set(SCENARIO_HEADER, context.scenario);
  }

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, "We couldn’t connect. Check your internet connection and try again.");
  }

  if (!response.ok) {
    let code: string | undefined;
    let message = response.status >= 500 ? "Something went wrong on our side." : "That didn’t work.";
    try {
      const body = (await response.json()) as { title?: unknown; code?: unknown };
      if (typeof body.title === "string") message = body.title;
      if (typeof body.code === "string") code = body.code;
    } catch {
      // Body was not JSON; keep the generic message.
    }
    throw new ApiError(response.status, message, code);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
