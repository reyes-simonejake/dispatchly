/**
 * What this tab knows about money requests that have not been answered for. One entry per request (what, on which
 * record, with which figures), each with its Idempotency-Key: trying the same request again sends the same key, so it
 * can never move money twice, however many times the dialog is closed and opened. A request whose answer never came
 * (timeout, no network, server error) stays marked "unsure" until something on that record succeeds, and before a
 * *different* request is sent on it the person is told that the earlier one may have gone through.
 *
 * Kept in memory only, so it lasts as long as the tab.
 */
import { ApiError } from "@/api/client";

export interface Attempt<Draft = unknown> {
  fingerprint: string;
  key: string;
  /** No answer came: it may have gone through. */
  unsure: boolean;
  /** What the person typed, so the box can be filled in the same way and the retry is the same request. */
  draft: Draft;
}

export function createAttemptLedger(make: () => string = () => crypto.randomUUID()) {
  const scopes = new Map<string, { attempts: Map<string, Attempt>; told: Set<string> }>();
  const of = (scope: string) => {
    let found = scopes.get(scope);
    if (!found) scopes.set(scope, (found = { attempts: new Map(), told: new Set() }));
    return found;
  };
  const unsureOf = <Draft>(scope: string) => [...(scopes.get(scope)?.attempts.values() ?? [])].filter((a) => a.unsure).at(-1) as Attempt<Draft> | undefined;
  return {
    keyFor<Draft>(scope: string, fingerprint: string, draft: Draft): string {
      const { attempts } = of(scope);
      let attempt = attempts.get(fingerprint);
      if (!attempt) attempts.set(fingerprint, (attempt = { fingerprint, key: make(), unsure: false, draft }));
      return attempt.key;
    },
    /** It went through (or was answered for good): nothing on this record is open any more. */
    done(scope: string): void {
      scopes.delete(scope);
    },
    /** It failed. A later refusal never clears an earlier "unsure": only a success does. */
    failed(scope: string, key: string, unknown: boolean): void {
      const found = scopes.get(scope);
      const attempt = [...(found?.attempts.values() ?? [])].find((a) => a.key === key);
      if (!found || !attempt || !unknown) return;
      attempt.unsure = true;
      found.told.clear();
    },
    unsure: unsureOf,
    /**
     * The earlier attempt the person has to hear about before this request is sent, if any. Sending an unsure request
     * again is always safe (same key), so that one never asks.
     */
    mustWarn<Draft>(scope: string, fingerprint: string): Attempt<Draft> | undefined {
      const found = scopes.get(scope);
      if (!found || found.told.has(fingerprint) || found.attempts.get(fingerprint)?.unsure) return undefined;
      return unsureOf<Draft>(scope);
    },
    told(scope: string, fingerprint: string): void {
      of(scope).told.add(fingerprint);
    },
  };
}

export const attempts = createAttemptLedger();

/**
 * Did the server possibly act? A refusal (4xx) means no. So does `payments_unavailable`, which the API only sends when
 * nothing moved. Silence, a timeout, a server error or an answer we could not read all mean we do not know.
 */
export function isUnknownOutcome(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.code === "payments_unavailable") return false;
  return error.status === 0 || error.status === 408 || error.status >= 500;
}
