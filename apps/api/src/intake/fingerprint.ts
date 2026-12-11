import { createHmac } from "node:crypto";
import { clientAddressKey } from "../common/client-address.js";

/**
 * Pure. The anonymous abuse key for public intake: HMAC-SHA256(key, client address) as 64 hex characters, the
 * shape `app_public_lead_intake` demands. The raw address never reaches the database or the logs.
 * Only the address counts (IPv6: its /64). Nothing the client can choose, such as User-Agent, goes in (SEC-16).
 */
export function intakeFingerprint(key: Buffer, ip: string | undefined): string {
  return createHmac("sha256", key).update(clientAddressKey(ip)).digest("hex");
}

/** Pure. A form field a human never sees: if it has any text, a bot filled it. */
export function honeypotTripped(website: string | undefined): boolean {
  return website !== undefined && website.trim().length > 0;
}
