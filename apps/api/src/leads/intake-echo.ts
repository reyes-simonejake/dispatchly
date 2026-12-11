/** The line the database writes on a lead's timeline when the public form stores it (see app_public_lead_intake). */
export const INTAKE_ECHO_TEXT = "Lead received from the website form.";

/**
 * Pure. True for that automatic line. Every screen already shows how a lead arrived ("Lead received", service and
 * channel, generated from the lead itself), so returning this line as well showed one event twice.
 */
export function isIntakeEcho(e: { kind: string; text: string; actor?: unknown }): boolean {
  return e.kind === "STATUS" && !e.actor && e.text === INTAKE_ECHO_TEXT;
}
