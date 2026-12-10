import { createHmac, randomBytes } from "node:crypto";

/** A new opaque refresh token: 32 random bytes, url-safe (43 characters). Carries no claims. */
export function generateRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * What is stored and looked up: HMAC-SHA256(JWT_REFRESH_SECRET, token) as 64 hex characters. The database never
 * sees the token, and a leaked database cannot be used to mint one without the secret. The column and the
 * `app_refresh_token_lookup` function take exactly this hex string.
 */
export function hashRefreshToken(secret: string, token: string): string {
  return createHmac("sha256", secret).update("refresh-token:v1:").update(token).digest("hex");
}

/**
 * Domain-separated key for the public-intake fingerprint, derived from the refresh secret so no extra secret has
 * to be configured. Different label, so it can never collide with a token hash.
 */
export function deriveFingerprintKey(secret: string): Buffer {
  return createHmac("sha256", secret).update("intake-fingerprint:v1").digest();
}

/** The stored facts about a presented refresh token (what app_refresh_token_lookup returns). */
export interface RefreshTokenRow {
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
}

export type RefreshDecision =
  | { action: "rotate" }
  /** Unknown, expired or malformed: answer 401 `refresh_invalid`. */
  | { action: "reject" }
  /** A token that was already ROTATED came back: two parties hold it, so treat the whole login as stolen. */
  | { action: "reuse" };

/**
 * Pure. Refresh-token rotation policy. A token is good exactly once: using it revokes it and issues its
 * successor. Presenting a rotated token means two parties hold it, so the
 * caller revokes the whole family and the user's access tokens. A token that was revoked WITHOUT being rotated
 * (logout, or already killed by a family revocation) and an expired token are simply rejected: a stale client
 * retrying after logout must not log the user out of their other devices.
 */
export function decideRefresh(row: RefreshTokenRow | null, now: Date): RefreshDecision {
  if (!row) return { action: "reject" };
  if (row.replacedById !== null) return { action: "reuse" };
  if (row.revokedAt !== null) return { action: "reject" };
  if (row.expiresAt.getTime() <= now.getTime()) return { action: "reject" };
  return { action: "rotate" };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Pure (SEC-23). The moment a login ends however often it is rotated. */
export function sessionEnd(loggedInAt: Date, maxDays: number): Date {
  return new Date(loggedInAt.getTime() + maxDays * DAY_MS);
}

/** Pure. Absolute expiry of a refresh token issued at `now`, never past the end of its login. */
export function refreshExpiry(now: Date, ttlDays: number, loginEndsAt?: Date): Date {
  const expiry = new Date(now.getTime() + ttlDays * DAY_MS);
  return loginEndsAt && loginEndsAt < expiry ? loginEndsAt : expiry;
}
