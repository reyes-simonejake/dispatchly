import { createHmac } from "node:crypto";

/**
 * Pure. The anonymous abuse key for public intake: HMAC-SHA256(key, ip | user-agent) as 64 hex characters, the
 * shape `app_public_lead_intake` demands. The raw address never reaches the database or the logs.
 * Inputs are length-capped so a hostile header cannot make the server hash megabytes.
 */
export function intakeFingerprint(key: Buffer, ip: string | undefined, userAgent: string | undefined): string {
  return createHmac("sha256", key)
    .update((ip ?? "unknown").slice(0, 64))
    .update("|")
    .update((userAgent ?? "").slice(0, 300))
    .digest("hex");
}

/** Pure. A form field a human never sees: if it has any text, a bot filled it. */
export function honeypotTripped(website: string | undefined): boolean {
  return website !== undefined && website.trim().length > 0;
}
